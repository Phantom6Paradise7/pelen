# RPC (tRPC v11 + Zod v4)

`@pelen/kit/rpc` and `@pelen/kit/rpc/server` provide an optional, end-to-end typed tRPC v11 + Zod v4 bridge over Pelen's chat engine, AI settings service, usage service, hardware telemetry sampler, and evaluation engine — keeping core `@pelen/kit/ai`, `@pelen/kit/chat`, `@pelen/kit/eval`, and `@pelen/kit/ui` completely free of tRPC or Zod dependencies.

## Optional peer dependencies

Install the RPC peers only when your app opts into `@pelen/kit/rpc`:

```bash
npm install zod@^4 @trpc/server@^11 @trpc/client@^11
```

## Server: composing `createPelenRouter`

Build sub-routers around Pelen's transport-agnostic services (`createChatEngine`, `createAiSettingsService`, `createUsageService`, `createSystemSampler`, `createEvalEngine`), compose them with `createPelenRouter`, and expose them through Fetch or Hono:

```ts
import { anthropic, memoryUsageLedger, openai, pelen } from "@pelen/kit/ai";
import {
  createAiSettingsService,
  createChatEngine,
  createUsageService,
  memoryLadderStore,
  memorySessionStore,
} from "@pelen/kit/chat/server";
import { createEvalEngine, memoryEvalStore } from "@pelen/kit/eval/server";
import {
  createAiSettingsTrpcRouter,
  createChatTrpcRouter,
  createEvalTrpcRouter,
  createHonoTrpcRoute,
  createPelenFetchHandler,
  createPelenRouter,
  createSystemTrpcRouter,
  createUsageTrpcRouter,
} from "@pelen/kit/rpc/server";
import { createNativeSystemSampler } from "@pelen/kit/system/native";

const router = pelen()
  .use(anthropic({ defaultModel: "claude-sonnet-5-5" }))
  .use(openai({ defaultModel: "gpt-6-luna" }))
  .fallback("anthropic", "openai")
  .usage(memoryUsageLedger())
  .build();

const aiSettingsService = createAiSettingsService({ router, ladderStore: memoryLadderStore() });
const usageService = createUsageService({ router });
const chatEngine = createChatEngine({
  router,
  store: memorySessionStore(),
  resolveRouting: aiSettingsService.ladder!.resolveRouting,
});
const systemSampler = createNativeSystemSampler();
const evalEngine = createEvalEngine({ store: memoryEvalStore(), router });

export const appRouter = createPelenRouter({
  chat: createChatTrpcRouter({ engine: chatEngine }),
  aiSettings: createAiSettingsTrpcRouter({ service: aiSettingsService }),
  usage: createUsageTrpcRouter({ service: usageService }),
  system: createSystemTrpcRouter({ sampler: systemSampler, intervalMs: 2000 }),
  eval: createEvalTrpcRouter({ engine: evalEngine }),
});

export type AppRouter = typeof appRouter;

// Standard Fetch handler (Bun, Node, Deno)
export const handleTrpc = createPelenFetchHandler({
  router: appRouter,
  endpoint: "/api/trpc",
  maxBodyBytes: 1024 * 1024,
});

// Or mount directly inside Hono with zero Hono runtime dependency:
// app.all("/api/trpc/*", createHonoTrpcRoute({ router: appRouter, endpoint: "/api/trpc" }));
```

`createPelenFetchHandler` enforces a request body cap (`maxBodyBytes`, default 1 MiB), attaches `cache-control: no-store`, and sanitizes Zod validation errors without leaking stack traces or provider secrets. When using a typed principal context (`Ctx`), pass `createContext` to `createPelenFetchHandler` and a shared `trpc` instance (`createPelenTrpc<PelenTrpcContext<Ctx>>`) to `createUsageTrpcRouter({ service, trpc })` so `UsageService.resolveQuery(ctx, query)` receives the authenticated principal.

## Client: `createPelenClient` & UI adapters

`createPelenClient` automatically splits traffic between `httpBatchStreamLink` (for streaming procedures such as `chat.send`, `system.stream`, and `eval.stream`) and `httpBatchLink` (for standard queries and mutations):

```ts continue
import {
  createPelenClient,
  trpcAiSettingsClient,
  trpcChatTransport,
  trpcEvalClient,
  trpcSystemTelemetryClient,
  trpcUsageClient,
} from "@pelen/kit/rpc";

// In your client module, import the router type: import type { AppRouter } from "../server/router";

export const trpc = createPelenClient<AppRouter>({
  url: "/api/trpc",
});

// Plug directly into @pelen/kit/ui controllers:
export const chatTransport = trpcChatTransport(trpc);
export const aiSettingsClient = trpcAiSettingsClient(trpc);
export const usageClient = trpcUsageClient(trpc);
export const systemClient = trpcSystemTelemetryClient(trpc);
export const evalClient = trpcEvalClient(trpc.eval);

// Forward AbortSignal on usage queries (for example from createUsageCost):
const controller = new AbortController();
const usageSnapshot = await usageClient.get({ scope: "chat" }, { signal: controller.signal });
void usageSnapshot;
```

Because `trpcChatTransport`, `trpcAiSettingsClient` (which exposes `ladder.save`, `ladder.models`, and `ladder.refreshModels` matching `aiSettings.ladder.*`), `trpcUsageClient`, `trpcSystemTelemetryClient`, and `trpcEvalClient` implement the exact same interfaces as Pelen's SSE/HTTP transports, `<ChatPanel>`, `<AiSettingsPanel>` (including `<FallbackLadderEditor>`), `<UsageCostPanel>`, `<SystemStatusStrip>`, and `<EvalLab>` work unchanged.

## Zod v4 helpers for AI tools & structured output

### `zodChatTool` (`@pelen/kit/rpc/server`)

Creates a `DefinedTool` backed by a Zod v4 schema — generating Draft-07 JSON Schema via `z.toJSONSchema` and validating model-supplied arguments via `safeParse`:

```ts
import { z } from "zod";
import { zodChatTool } from "@pelen/kit/rpc/server";

export const lookupTicket = zodChatTool({
  name: "lookup_ticket",
  description: "Fetch a support ticket by id.",
  input: z.object({
    ticketId: z.string().min(1),
  }),
  activityLabel: ({ ticketId }) => `Looking up ${ticketId}…`,
  execute: async ({ ticketId }) => ({ ticketId, status: "open" }),
  summarize: (res) => `${res.ticketId} (${res.status})`,
});
```

### `zodStructuredSchema` (`@pelen/kit/rpc`)

Converts any Zod v4 schema into a `@pelen/kit/ai`-compatible `StructuredSchema<T>` for `router.completeObject(...)`:

```ts
import { z } from "zod";
import { zodStructuredSchema } from "@pelen/kit/rpc";

const ReleaseNotes = zodStructuredSchema(
  z.object({
    version: z.string(),
    highlights: z.array(z.string()),
  }),
  "ReleaseNotes",
);

// const result = await router.completeObject({ schema: ReleaseNotes, messages });
```

## Shared Zod v4 schemas

`@pelen/kit/rpc` also exports reusable Zod v4 schemas for every core contract:

- `ChatRequestSchema`, `ChatEventSchema`, `ChatUsageSchema`, `ChatAttachmentRefSchema`, `ChatSessionSummarySchema`, `StoredChatMessageSchema`, `UiMessageSchema`, `MediaPartSchema`
- `AiModelOverrideSchema`, `AiSettingsSnapshotSchema`, `AiLadderStateSchema`, `AiLadderWriteSchema`, `AiProviderModelsInputSchema`, `AiProviderModelOptionSchema`, `AiProviderModelsSchema`, `AiProviderModelSourceSchema`, `AiProviderModelDiscoveryIssueSchema`
- `UsageSnapshotQuerySchema`, `UsageSnapshotTotalsSchema`, `UsageSnapshotRowSchema`, `UsageSnapshotCapSchema`, `UsageSnapshotBudgetSchema`, `UsageSnapshotSchema`
- `SystemSnapshotSchema`
- `EvalDatasetSchema`, `EvalCaseSchema`, `EvalArtifactSchema`, `EvalScorerSpecSchema`, `EvalRunSchema`, `EvalUsageMetricsSchema`, `EvalEventSchema`, `EvalHumanReviewSchema`, and procedure input schemas
- `ThemeIdSchema`
