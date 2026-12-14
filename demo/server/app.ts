import { Hono } from "hono";
import {
  createAiSettingsService,
  createChatEngine,
  createUsageService,
  memoryLadderStore,
  memorySessionStore,
  type AiSettingsService,
  type ChatEngine,
  type UsageService,
} from "@pelen/kit/chat/server";
import type { EvalEngine } from "@pelen/kit/eval/server";
import {
  createAiSettingsTrpcRouter,
  createChatTrpcRouter,
  createEvalTrpcRouter,
  createPelenFetchHandler,
  createPelenRouter,
  createSystemTrpcRouter,
  createUsageTrpcRouter,
} from "@pelen/kit/rpc/server";
import { createNativeSystemSampler } from "@pelen/kit/system/native";
import {
  aiSettingsFeature,
  chatFeature,
  chatRoute,
  createPelenServer,
  evalFeature,
  systemFeature,
  usageFeature,
} from "@pelen/kit/server";
import type { SystemSampler } from "@pelen/kit/system/server";
import { createDemoAgent, createDemoCardStreamAdapter } from "./agent.js";
import { demoAssetResponse } from "./demo-assets.js";
import { createDemoEvalSetup } from "./eval/setup.js";
import { detectProviders } from "./providers.js";
import { createOverrideStore, MOCK_QUICK_PICKS, QUICK_PICKS } from "./settings.js";
import { demoJobTool } from "./tools.js";

function createDemoPelenRouter(
  chatEngine: ChatEngine<undefined>,
  aiSettingsService: AiSettingsService<undefined>,
  usageService: UsageService<undefined>,
  systemSampler: SystemSampler,
  evalEngine: EvalEngine,
) {
  return createPelenRouter({
    chat: createChatTrpcRouter({ engine: chatEngine }),
    aiSettings: createAiSettingsTrpcRouter({ service: aiSettingsService }),
    usage: createUsageTrpcRouter({ service: usageService }),
    system: createSystemTrpcRouter({ sampler: systemSampler }),
    eval: createEvalTrpcRouter({ engine: evalEngine }),
  });
}

export type DemoPelenRouter = ReturnType<typeof createDemoPelenRouter>;

export function createApp(env: Record<string, string | undefined>): Hono {
  const app = new Hono();
  const detected = detectProviders(env);
  const store = memorySessionStore<undefined>();
  const sampler = createNativeSystemSampler({ minIntervalMs: 1_000 });
  const agent = createDemoAgent({ liveMode: detected.mode === "live", sampler });
  const { getOverride, setOverride } = createOverrideStore();
  const quickPicks = detected.mode === "live"
    ? QUICK_PICKS.filter(pick => detected.providers.includes(pick.provider))
    : MOCK_QUICK_PICKS;

  const logError = (scope: string) => (err: unknown) => {
    console.error(`[${scope}] request failed:`, err instanceof Error ? err.name : "unknown");
  };

  const evalSetup = createDemoEvalSetup({
    router: detected.router,
    mode: detected.mode,
    onError: logError("eval"),
  });

  const ladderStore = memoryLadderStore<undefined>();

  const aiSettingsService = createAiSettingsService({
    router: detected.router,
    getOverride,
    setOverride,
    ladderStore,
    quickPicks,
  });

  const chatEngine = createChatEngine({
    router: detected.router,
    agent,
    tools: [...agent.tools, demoJobTool],
    streamAdapter: createDemoCardStreamAdapter(),
    store,
    resolveRouting: aiSettingsService.ladder!.resolveRouting,
    onError: logError("chat"),
  });

  const usageService = createUsageService<undefined>({
    router: detected.router,
  });

  const pelenRouter = createDemoPelenRouter(
    chatEngine,
    aiSettingsService,
    usageService,
    sampler,
    evalSetup.engine,
  );
  const trpc = createPelenFetchHandler({
    router: pelenRouter,
    endpoint: "/api/trpc",
    onError: ({ error }) => logError("trpc")(error),
  });

  const pelen = createPelenServer({
    router: detected.router,
    onError: (err, info) => logError(info.feature)(err),
    health: { details: () => ({ mode: detected.mode, providers: detected.providers }) },
    chat: chatFeature({ engine: chatEngine }),
    settings: aiSettingsFeature<undefined>({
      getOverride,
      setOverride,
      quickPicks,
      ladder: { store: ladderStore },
    }),
    usage: usageFeature({ service: usageService }),
    system: systemFeature({ sampler, intervalMs: 2_000 }),
    eval: evalFeature({ engine: evalSetup.engine }),
    routes: [
      chatRoute({ path: "/eval/copilot", engine: evalSetup.copilotChatEngine }),
      {
        method: ["GET", "POST"],
        path: "/trpc/*",
        contentTypes: ["application/json"],
        handler: req => trpc(req),
      },
      {
        method: "GET",
        path: "/demo-assets/:name",
        public: true,
        handler: (_req, { params }) => demoAssetResponse(params.name!),
      },
    ],
  });

  app.all("/api/*", async c => {
    if (c.req.path.startsWith("/api/eval") || c.req.path.includes("eval.")) {
      await evalSetup.ready();
    }
    return pelen(c.req.raw);
  });

  return app;
}
