import { describe, expect, expectTypeOf, it } from "vitest";
import type { RouteLadder, RouterLadderSettings } from "../dist/ai/index.js";
import type { AiLadderClient, StoredChatMessage as ClientStoredChatMessage } from "../dist/chat/index.js";
import type { StoredChatMessage as ServerStoredChatMessage } from "../dist/chat/server/index.js";

describe("public package API", () => {
  it("exports stable entrypoint surfaces", async () => {
    const [
      root,
      ai,
      themes,
      chat,
      chatServer,
      system,
      systemServer,
      evalClient,
      evalServer,
      rpc,
      rpcServer,
      skills,
      testing,
      server,
    ] = await Promise.all([
      import("../dist/index.js"),
      import("../dist/ai/index.js"),
      import("../dist/themes/index.js"),
      import("../dist/chat/index.js"),
      import("../dist/chat/server/index.js"),
      import("../dist/system/index.js"),
      import("../dist/system/server/index.js"),
      import("../dist/eval/index.js"),
      import("../dist/eval/server/index.js"),
      import("../dist/rpc/index.js"),
      import("../dist/rpc/server/index.js"),
      import("../dist/skills/index.js"),
      import("../dist/testing/index.js"),
      import("../dist/server/index.js"),
    ]);
    for (const mod of [
      root,
      ai,
      themes,
      chat,
      chatServer,
      system,
      systemServer,
      evalClient,
      evalServer,
      rpc,
      rpcServer,
      skills,
      testing,
      server,
    ]) {
      expect(Object.keys(mod).sort()).toMatchSnapshot();
    }
    expect(Object.keys(root).sort()).toEqual(Object.keys(ai).sort());
    expect(Object.keys(ai)).toEqual(
      expect.arrayContaining([
        "pelen",
        "createRouter",
        "PelenError",
        "ModelNotAllowedError",
        "RoutesExhaustedError",
        "PELEN_VERSION",
        "PELEN_USER_AGENT",
        "readEnv",
        "anthropic",
        "openai",
        "opencodeGo",
        "custom",
        "openaiCompatible",
        "lmstudio",
        "memoryCooldownStore",
        "memoryUsageLedger",
        "DEFAULT_MODEL_PRICING",
        "estimateUsageCostUsd",
        "resolveUsageCostUsd",
        "UnsupportedUsageQueryError",
        "evaluateProviderBudget",
        "parseRateLimitHeaders",
        "defineTool",
        "isDefinedTool",
        "toolMediaResult",
        "isToolMediaResult",
        "defineAgent",
        "parsePromptMarkdown",
        "renderPromptTemplate",
        "maxLengthGuardrail",
        "piiRedactGuardrail",
        "stripThinkTagsGuardrail",
        "toolAllowlistGuardrail",
        "toolOutputCapGuardrail",
        "blockedPatternsGuardrail",
        "runInputGuardrails",
        "runOutputGuardrails",
        "runToolGuardrails",
      ]),
    );
    expect(Object.keys(ai)).not.toContain("normalizeUsageAttribution");
    expect(Object.keys(themes)).toEqual(
      expect.arrayContaining([
        "THEMES",
        "THEME_IDS",
        "PALETTES",
        "SEMANTIC_TOKENS",
        "CHART_TOKENS",
        "SYNTAX_TOKENS",
        "TYPOGRAPHY",
        "initTheme",
        "setTheme",
        "getTheme",
        "subscribeTheme",
        "resolveTheme",
        "themeInlineScript",
        "THEME_INLINE_SCRIPT",
      ]),
    );
    expect(themes.THEME_IDS).toHaveLength(18);
    expect(themes.THEME_IDS).toEqual(
      expect.arrayContaining(["gallery", "white-cube", "atelier", "parchment", "obsidian"]),
    );
    expect(Object.keys(chat)).toEqual(
      expect.arrayContaining([
        "encodeSSE",
        "createSSEParser",
        "parseChatEvent",
        "reduceChat",
        "initialChatState",
        "sseTransport",
        "scriptedTransport",
        "scriptedReply",
        "streamChat",
        "CHAT_PROTOCOL_HEADER",
        "CHAT_PROTOCOL_VERSION",
        "tokenizeCode",
        "MAX_HIGHLIGHT_CHARS",
        "safeMediaUrl",
        "chatEndpoints",
        "usageEndpoints",
        "isUsageSnapshot",
        "createUsageClient",
        "isChatUsage",
        "isCustomPart",
        "parseCustomPart",
        "MAX_CUSTOM_PART_ID_LEN",
        "MAX_CUSTOM_PART_KIND_LEN",
        "MAX_CUSTOM_PART_BYTES",
        "MAX_CUSTOM_PART_DEPTH",
        "MAX_CUSTOM_PART_NODES",
        "MAX_CUSTOM_PARTS_PER_MESSAGE",
      ]),
    );
    expect(Object.keys(chatServer)).toEqual(
      expect.arrayContaining([
        "createSSEResponse",
        "createChatEngine",
        "ChatEngineError",
        "createChatHandler",
        "createChatSessionsHandler",
        "createHonoChatRoute",
        "createAiSettingsService",
        "AiSettingsError",
        "createAiSettingsHandler",
        "memorySessionStore",
        "createUsageService",
        "createUsageHandler",
        "UsageServiceError",
        "toChatError",
        "SAFE_CHAT_ERROR_MESSAGES",
        "runToolLoop",
        "defaultRouterStreamAdapter",
        "isToolCustomResult",
        "toolCustomResult",
      ]),
    );
    expect(Object.keys(chatServer)).not.toContain("runToolLoopInternal");
    expect(Object.keys(chatServer)).not.toContain("mapUsageServiceError");
    expect(Object.keys(chatServer)).not.toContain("parseUsageQueryFromUrl");
    expect(Object.keys(system)).toEqual(
      expect.arrayContaining([
        "formatGib",
        "formatBytesPerSec",
        "formatPercent",
        "formatTempC",
        "createTelemetryHistory",
        "fetchSystemSnapshot",
        "sseSystemTelemetryClient",
        "systemEndpoints",
      ]),
    );
    expect(Object.keys(systemServer)).toEqual(
      expect.arrayContaining([
        "createSystemSampler",
        "createSystemHandler",
        "createSystemSSEHandler",
      ]),
    );
    expect(Object.keys(evalClient)).toEqual(
      expect.arrayContaining([
        "safeArtifactUrl",
        "EVAL_PROTOCOL_HEADER",
        "EVAL_PROTOCOL_VERSION",
        "encodeEvalSSE",
        "createEvalSSEParser",
        "isEvalEvent",
        "isEvalArtifact",
        "isEvalTargetToolCall",
        "initialEvalRunStreamState",
        "reduceEvalRun",
        "wilsonInterval95",
        "percentile",
        "computeRunMetrics",
        "computeConcordance",
        "compareRuns",
        "mergeEvalUsage",
        "computeCaseUsage",
        "parseEvalDatasetJsonl",
        "serializeEvalDatasetJsonl",
        "createEvalClient",
        "EvalClientError",
        "evalEndpoints",
      ]),
    );
    expect(Object.keys(evalServer)).toEqual(
      expect.arrayContaining([
        "EvalEngineError",
        "sanitizeEvalError",
        "memoryEvalStore",
        "createFunctionTarget",
        "createHttpTarget",
        "createPassthroughTarget",
        "createRouterPromptTarget",
        "createStructuredTarget",
        "createJsonlIngestionAdapter",
        "createRecordMapperAdapter",
        "DETERMINISTIC_SCORERS",
        "MEDIA_TECHNICAL_SCORERS",
        "validateJsonSchema",
        "createLlmJudgeScorer",
        "createJudgePanelScorer",
        "createDefaultScorerRegistry",
        "createEvalEngine",
        "createEvalSSEHandler",
        "createEvalHandler",
        "createEvalCopilotTools",
        "createEvalCopilotAgent",
        "redactEvalSecrets",
      ]),
    );
    expect(Object.keys(rpc)).toEqual(
      expect.arrayContaining([
        "createPelenClient",
        "trpcChatTransport",
        "trpcAiSettingsClient",
        "trpcSystemTelemetryClient",
        "trpcEvalClient",
        "trpcUsageClient",
        "zodStructuredSchema",
        "ChatRequestSchema",
        "ChatEventSchema",
        "ChatUsageSchema",
        "CustomPartSchema",
        "MediaPartSchema",
        "UiMessagePartSchema",
        "UiMessageSchema",
        "AiSettingsSnapshotSchema",
        "SystemSnapshotSchema",
        "EvalDatasetSchema",
        "EvalRunSchema",
        "EvalEventSchema",
        "ThemeIdSchema",
        "UsageSnapshotQuerySchema",
        "UsageSnapshotTotalsSchema",
        "UsageSnapshotRowSchema",
        "UsageSnapshotCapSchema",
        "UsageSnapshotBudgetSchema",
        "UsageSnapshotSchema",
      ]),
    );
    expect(Object.keys(rpc)).not.toContain("createUsageTrpcRouter");
    expect(Object.keys(rpcServer)).toEqual(
      expect.arrayContaining([
        "createPelenTrpc",
        "createPelenRouter",
        "createChatTrpcRouter",
        "createAiSettingsTrpcRouter",
        "createSystemTrpcRouter",
        "createEvalTrpcRouter",
        "createUsageTrpcRouter",
        "createPelenFetchHandler",
        "createHonoTrpcRoute",
        "zodChatTool",
      ]),
    );
    expect(Object.keys(skills)).toEqual(expect.arrayContaining(["PELEN_SKILLS", "listSkills", "getSkill"]));
    expect(Object.keys(testing).sort()).toEqual([
      "PelenAssertionError",
      "PelenScriptError",
      "TEST_EPOCH_MS",
      "attemptRecorder",
      "collectStream",
      "createTestRouter",
      "expectRoutes",
      "fail",
      "formatTrace",
      "inspectableCooldownStore",
      "readChatEvents",
      "recordingEvalStore",
      "recordingUsageLedger",
      "reply",
      "runChatTurn",
      "scriptedJudge",
      "scriptedModel",
      "scriptedProvider",
      "scriptedScorer",
      "scriptedSystemProbe",
      "sequentialIds",
      "systemSnapshot",
      "testClock",
      "testSessionStore",
      "traceRouter",
    ]);
    expect(Object.keys(server).sort()).toEqual([
      "aiSettingsFeature",
      "chatFeature",
      "chatRoute",
      "createPelenServer",
      "evalFeature",
      "systemFeature",
      "usageFeature",
    ]);
  }, 30_000); // cold parallel import of every dist Entry Point

  it("exports the fallback ladder surfaces from the built package", async () => {
    const [chat, chatServer, rpc] = await Promise.all([
      import("../dist/chat/index.js"),
      import("../dist/chat/server/index.js"),
      import("../dist/rpc/index.js"),
    ]);

    expect(typeof chat.aiSettingsLadderEndpoints).toBe("function");
    expect(chat.aiSettingsLadderEndpoints("/api/ai/settings")).toEqual({
      ladder: "/api/ai/settings/ladder",
      models: "/api/ai/settings/ladder/models",
    });

    expect(typeof chatServer.memoryLadderStore).toBe("function");
    expect(typeof chatServer.createAiSettingsLadderHandlers).toBe("function");

    for (const name of [
      "AiProviderModelSourceSchema",
      "AiProviderModelDiscoveryIssueSchema",
      "AiLadderStateSchema",
      "AiLadderWriteSchema",
      "AiProviderModelsInputSchema",
      "AiProviderModelOptionSchema",
      "AiProviderModelsSchema",
    ] as const) {
      expect(rpc[name], `@pelen/kit/rpc must export ${name}`).toBeDefined();
      expect(typeof rpc[name].safeParse, `@pelen/kit/rpc ${name} must be a Zod schema`).toBe("function");
    }
  }, 30_000);

  it("exports the fallback ladder types from the built declarations", () => {
    expectTypeOf<RouteLadder>().toMatchTypeOf<readonly { provider: string; model: string }[]>();
    expectTypeOf<RouteLadder[number]["model"]>().toEqualTypeOf<string>();
    expectTypeOf<RouterLadderSettings["validateLadder"]>().toBeFunction();
    expectTypeOf<RouterLadderSettings["listProviderModels"]>().toBeFunction();
    expectTypeOf<AiLadderClient["save"]>().toBeFunction();
    expectTypeOf<AiLadderClient["models"]>().toBeFunction();
    expectTypeOf<AiLadderClient["refreshModels"]>().toBeFunction();
  });

  it("exports Host Entry Point surfaces", async () => {
    const [ai, aiFs] = await Promise.all([
      import("../dist/ai/index.js"),
      import("../dist/ai/fs/index.js"),
    ]);
    expect(Object.keys(aiFs).sort()).toEqual([
      "fileCooldownStore",
      "loadPromptDir",
      "loadPromptFile",
      "openCodeAuthFile",
    ]);
    for (const moved of Object.keys(aiFs)) expect(Object.keys(ai)).not.toContain(moved);

    const [evalServer, evalFs] = await Promise.all([
      import("../dist/eval/server/index.js"),
      import("../dist/eval/fs/index.js"),
    ]);
    expect(Object.keys(evalFs).sort()).toEqual(["fileEvalStore"]);
    expect(Object.keys(evalServer)).not.toContain("fileEvalStore");

    const [systemServer, systemNative] = await Promise.all([
      import("../dist/system/server/index.js"),
      import("../dist/system/native/index.js"),
    ]);
    expect(Object.keys(systemNative).sort()).toEqual([
      "createNativeSystemProbe",
      "createNativeSystemSampler",
    ]);
    expect(Object.keys(systemServer)).not.toContain("createNativeSystemProbe");
  }, 30_000);

  it("exports identical StoredChatMessage types from chat and chat/server", () => {
    expectTypeOf<ClientStoredChatMessage>().toEqualTypeOf<ServerStoredChatMessage>();
  });
});
