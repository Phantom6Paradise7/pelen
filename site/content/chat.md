# Chat

`@pelen/kit/chat` defines Chat Protocol v1: a small, typed Server-Sent Events protocol for streaming assistant replies, plus a pure reducer and client transports. It is isomorphic and has zero dependencies. `@pelen/kit/chat/server` implements the protocol on the server with Fetch-standard handlers wired to `@pelen/kit/ai`.

## Chat Protocol v1

Requests are `POST`ed as JSON (`{ sessionId?, message: { content, attachments? }, regenerate?, clientMessageId? }`) with the `x-pelen-chat: 1` header (`CHAT_PROTOCOL_HEADER`, `CHAT_PROTOCOL_VERSION`). The response is a `text/event-stream` of Chat Events, one JSON object per `data:` frame:

| Event | Shape | Meaning |
| --- | --- | --- |
| `session` | `{ type, sessionId, messageId }` | The server accepted the turn and names the session and reply. |
| `status` | `{ type, phase, label? }` | Human-readable progress, for example "Searching docs…". |
| `delta` | `{ type, text }` | Next chunk of assistant text. |
| `reasoning` | `{ type, text }` | Next chunk of model reasoning, shown in a disclosure. |
| `tool_call` | `{ type, id, name, args, activityLabel? }` | The model called a tool (with an optional human-readable activity label). |
| `tool_result` | `{ type, id, ok, summary?, result? }` | The tool finished. |
| `media` | `{ type: "media", media: MediaPart }` | Media attachment (`image`, `video`, or `audio`) produced or attached during the turn. |
| `custom` | `{ type: "custom", part: CustomPart }` | Adds or updates an application-defined card on the assistant message. |
| `done` | `{ type, finishReason, route?, usage? }` | The turn completed (`stop`, `length`, or `tool_limit`). |
| `aborted` | `{ type }` | The client stopped the turn. |
| `error` | `{ type, code, message, retryable }` | A sanitized, user-safe failure. |

## Custom Parts

A `CustomPart` has the shape `{ type: "custom", id, kind, data }`. Use an ASCII ID that starts with a letter or digit and can contain `.`, `_`, `:`, and `-`. Use a lowercase dot-separated kind such as `demo.job`. Each kind segment starts with a letter and may contain digits, underscores, and hyphens.

Use `parseCustomPart(value)` to validate input and get a canonical snapshot or `null`. Use `isCustomPart(value)` when you only need a type guard. Validation rejects cycles, accessors, non-finite numbers, and prototype keys (`__proto__`, `constructor`, `prototype`). The limits are exported from `@pelen/kit/chat`.

| Limit | Export | Maximum |
| --- | --- | --- |
| ID length | `MAX_CUSTOM_PART_ID_LEN` | 200 ASCII characters |
| Kind length | `MAX_CUSTOM_PART_KIND_LEN` | 128 ASCII characters |
| Complete part size | `MAX_CUSTOM_PART_BYTES` | 65,536 bytes of compact UTF-8 JSON |
| Data nesting | `MAX_CUSTOM_PART_DEPTH` | 16 nested containers |
| Values in data | `MAX_CUSTOM_PART_NODES` | 4,096 JSON values |
| Distinct IDs per assistant message | `MAX_CUSTOM_PARTS_PER_MESSAGE` | 64 |

Sending the same ID and kind replaces the previous snapshot in place. To change the kind, use a new ID.

Return `toolCustomResult(data, parts, summary?)` from a tool to publish parts after a successful result passes tool guardrails. Use `isToolCustomResult(value)` to recognize this branded wrapper when inspecting a tool return value. To include built-in media, wrap `toolMediaResult(data, media)` as the first argument of `toolCustomResult`. The model receives the inner data and the client receives display events.

```ts
import { toolMediaResult } from "@pelen/kit/ai";
import { toolCustomResult, type ChatTool } from "@pelen/kit/chat/server";

export const reportTool: ChatTool = {
  name: "open_report",
  parameters: { type: "object", properties: {} },
  execute: () => toolCustomResult(
    toolMediaResult({ ready: true }, [
      { kind: "image", url: "/reports/chart.png", alt: "Report chart" },
    ]),
    [{ type: "custom", id: "report", kind: "demo.report", data: { title: "Report ready" } }],
    "Report ready",
  ),
};
```

For progress while a tool runs, call `emitCustomPart` from its execution context. For application events, supply `onTurnStart` to `createChatEngine` or `createChatHandler`. The hook runs synchronously after the `session` event and before the Tool Loop, and can return a cleanup function to stop timers or subscriptions at turn end. The emitter returns `false` when it rejects a part or its scope has closed. Use the context's abort signal to stop ongoing work.

```ts
import type { Router } from "@pelen/kit/ai";
import { createChatEngine } from "@pelen/kit/chat/server";

declare function subscribeToProgress(listener: (pct: number) => void): () => void;

export function createProgressChat(router: Router) {
  return createChatEngine({
    router,
    onTurnStart({ signal, emitCustomPart }) {
      return subscribeToProgress((pct) => {
        if (!signal.aborted) {
          emitCustomPart({ type: "custom", id: "job", kind: "demo.job", data: { pct } });
        }
      });
    },
  });
}
```

Use the Chat Renderer Registry to display a card and provide actions. [See the SolidJS renderer example](/components#chat-renderer-registry).

## Server: `createChatHandler`

`createChatHandler` and `createAiSettingsHandler` return Fetch-standard `(req: Request) => Promise<Response>` handlers, whereas `createSSEResponse` returns a Fetch `Response` directly, streaming SSE events via a `ReadableStream`. Run the handlers on Node.js 22.13+ (including Hono and Next.js route handlers), Bun or Deno. See [Runtimes](/runtimes) for the Cloudflare Workers example and local test coverage. Persist cooldowns with `memoryCooldownStore` or a custom `CooldownStore`; the file-backed `fileCooldownStore` comes from the Host Entry Point `@pelen/kit/ai/fs` on Node, Bun and Deno. On Bun, pass `idleTimeout: 30` to `Bun.serve` so its 10-second default does not cut the stream between 15-second heartbeats.

```ts
import { openai, pelen } from "@pelen/kit/ai";
import { createChatHandler, createHonoChatRoute, memorySessionStore, type ChatTool } from "@pelen/kit/chat/server";

const router = pelen().use(openai({ defaultModel: "gpt-6-luna" })).build();

const statusTool: ChatTool<{ userId: string }> = {
  name: "lookup_status",
  description: "Return system health",
  parameters: { type: "object", properties: {} },
  execute: async () => ({ healthy: true }),
  summarize: () => "System healthy",
};

const options = {
  router,
  store: memorySessionStore({ principal: (ctx: { userId: string }) => ctx.userId }),
  // Verify a signed session cookie or bearer token here; never trust raw client headers.
  authorize: async (req: Request) => {
    const session = await verifySession(req);
    return session ? { userId: session.userId } : null;
  },
  system: "You are a concise assistant.",
  tools: [statusTool],
  maxToolSteps: 6,
  onError: (err: unknown) => console.error("chat error", err),
};

export const handleChat = createChatHandler(options);

// Hono: app.post("/api/chat", createHonoChatRoute(options));
export const honoChat = createHonoChatRoute(options);

declare function verifySession(req: Request): Promise<{ userId: string } | null>;
```

What you get for free:

- A bounded tool loop (`maxToolSteps`, default `8`) that ends with `finishReason: "tool_limit"`.
- Request size and message length limits, per-session turn locking, heartbeats, and abort propagation.
- Sanitized errors: upstream provider bodies never reach the client (`toChatError`, `SAFE_CHAT_ERROR_MESSAGES`, or your own `mapError`).
- `route: (ctx) => …` for a saved Model Override, or `resolveRouting: aiSettingsService.ladder.resolveRouting` to apply both Model Overrides and saved Ladder Overrides on each turn.

Need the same turn lifecycle outside HTTP/SSE (for example inside `@pelen/kit/rpc/server` or a custom WebSocket/worker layer)? Call `createChatEngine(options)` directly. It exposes `streamTurn(ctx, request, signal?)`, `listSessions(ctx)`, `getSession(ctx, id)`, and `deleteSession(ctx, id)` with optional `agent?: AgentDefinition<Ctx>` support and typed `ChatEngineError` codes.

## Session storage

Sessions sit behind the `ChatSessionStore<Ctx>` interface, so any database works:

```ts
import type { ChatSessionSummary } from "@pelen/kit/chat";
import type { StoredChatMessage } from "@pelen/kit/chat/server";

interface ChatSessionStore<Ctx> {
  principal?(ctx: Ctx): string | symbol;
  create(ctx: Ctx, init?: { title?: string }): Promise<{ id: string }>;
  load(ctx: Ctx, id: string): Promise<StoredChatMessage[] | null>;
  append(ctx: Ctx, id: string, messages: readonly StoredChatMessage[]): Promise<void>;
  truncate(ctx: Ctx, id: string, keepCount: number): Promise<void>;
  list(ctx: Ctx): Promise<ChatSessionSummary[]>;
  delete(ctx: Ctx, id: string): Promise<boolean>;
}
```

`memorySessionStore()` is the in-memory default for development and tests. Scope every read and write to the authorized principal.

Preserve the optional `StoredChatMessage.displayParts` field in custom stores. It holds the assistant's ordered display snapshot, including the latest data for each Custom Part, so the session reloads with the same cards and part order. The engine excludes display-only assistant rows from the model's history. For tRPC, `CustomPartSchema` validates individual cards and `UiMessagePartSchema` includes them in session responses.

To expose session history over HTTP without wiring routes by hand, use `createChatSessionsHandler({ store, authorize, basePath?, onError? })`. It returns a Fetch-standard `(req: Request) => Promise<Response>` serving `GET /` (`{ sessions }`), `GET /:id` (`{ id, messages }`), and `DELETE /:id` (`{ deleted: true }`), with `cache-control: no-store` on every response.

## AI Settings endpoint

`createAiSettingsHandler` serves the AI Settings Snapshot (`GET`), saves a Model Override (`PUT`), and resets to Deployment Defaults (`DELETE`). `<AiSettingsPanel endpoint="/api/ai/settings" />` talks to it directly. For non-HTTP callers (such as `@pelen/kit/rpc/server`), `createAiSettingsService({ router, getOverride?, setOverride?, ladderStore?, quickPicks?, defaults? })` provides the transport-agnostic `get(ctx)`, `setOverride(ctx, override)`, `resetOverride(ctx)`, and optional `ladder` (`save`, `models`, `resolveRouting`) methods.

To enable editable Route Ladders, pass an `AiLadderStore<Ctx>` (or `memoryLadderStore()` for single-process development) to `createAiSettingsService`, mount `createAiSettingsLadderHandlers({ service, authorize })` at the URLs from `aiSettingsLadderEndpoints("/api/ai/settings")` (`PUT /api/ai/settings/ladder` and `GET`/`POST /api/ai/settings/ladder/models`), and wire `resolveRouting: service.ladder!.resolveRouting` into `createChatEngine`:

```ts
import type { Router } from "@pelen/kit/ai";
import { aiSettingsLadderEndpoints, type AiModelOverride } from "@pelen/kit/chat";
import {
  createAiSettingsHandler,
  createAiSettingsLadderHandlers,
  createAiSettingsService,
  createChatEngine,
  memoryLadderStore,
} from "@pelen/kit/chat/server";

// Host-provided: your router, admin check, and settings table.
declare const router: Router;
declare function verifyAdmin(req: Request): Promise<{ userId: string } | null>;
declare const db: {
  getOverride(userId: string): Promise<AiModelOverride | null>;
  setOverride(userId: string, next: AiModelOverride | null): Promise<void>;
};

// Single-tenant in-memory default for local dev; supply a principal-keyed AiLadderStore in production.
const ladderStore = memoryLadderStore<{ userId: string }>();

export const aiSettingsService = createAiSettingsService({
  router,
  getOverride: (ctx) => db.getOverride(ctx.userId),
  setOverride: (ctx, next) => db.setOverride(ctx.userId, next),
  ladderStore,
  quickPicks: [{ id: "fast", label: "Fast", provider: "openai", model: "gpt-6-luna", capabilities: ["tools", "json"] }],
});

export const chatEngine = createChatEngine({
  router,
  resolveRouting: aiSettingsService.ladder!.resolveRouting,
});

const authorize = async (req: Request) => {
  const admin = await verifyAdmin(req);
  return admin ? { userId: admin.userId } : null;
};

export const handleAiSettings = createAiSettingsHandler({ service: aiSettingsService, authorize });
export const handleAiSettingsLadder = createAiSettingsLadderHandlers({ service: aiSettingsService, authorize });
export const ladderPaths = aiSettingsLadderEndpoints("/api/ai/settings");
```

## Usage reporting & turn cost accounting

Chat Protocol v1 carries optional accounting fields without breaking existing clients:

- **Additive `ChatUsage` & `ChatState.sessionUsage`:** The `done` event's `usage` (`ChatUsage`, validated by `isChatUsage`) carries additive `cachedInputTokens`, `estimatedCostUsd`, and `costIncomplete` fields alongside `inputTokens`, `outputTokens`, and `totalTokens`. `reduceChat` records per-message `usage` and `route` and rolls them into `ChatState.sessionUsage` (also preserved across reloads on `StoredChatMessage.usage` / `ChatSessionSummary.usage`).
- **Tool-loop attribution:** `createChatEngine` and `runToolLoop` attach normalized `UsageAttribution` (`scope: "chat"`, `sessionId`) to every model call in the turn so the backing Router's `UsageLedger` tracks multi-step tool loops accurately.
- **Usage Service & Handler (`@pelen/kit/chat/server`):** `createUsageService({ router, resolveQuery?, includeBudget? })` projects `router.usage` reports into validated, client-safe `UsageSnapshot` payloads and raises sanitized `UsageServiceError` errors with fixed client-safe messages. Supply `resolveQuery(ctx, query)` to enforce tenant or principal `tags` / `sessionId` scoping; when `resolveQuery` is provided, `includeBudget` defaults to `false` so unfiltered deployment-wide `BudgetPolicy` caps are not disclosed across tenants unless you explicitly set `includeBudget: true`. Expose it over HTTP with `createUsageHandler({ service, authorize?, onError? })` (serves `GET` with `cache-control: no-store` and `405` + `Allow: GET` on other methods) or mount `usageFeature` on `createPelenServer`.
- **Isomorphic Usage Client (`@pelen/kit/chat`):** `usageEndpoints(apiBase)` resolves `{ usage: "{apiBase}/ai/usage" }`, `createUsageClient({ endpoint?, apiBase?, headers?, credentials?, fetch? })` fetches validated snapshots (checking `isUsageSnapshot`, enforcing bounded filter lengths, and forwarding `AbortSignal`).

```ts
import type { Router } from "@pelen/kit/ai";
import { createUsageClient, isUsageSnapshot, usageEndpoints } from "@pelen/kit/chat";
import { createUsageHandler, createUsageService } from "@pelen/kit/chat/server";

type User = { tenantId: string };
declare const router: Router;
declare function verifySession(req: Request): Promise<User | null>;

const usageService = createUsageService<User>({
  router,
  resolveQuery: (ctx, query) => ({
    ...query,
    tags: { tenant: ctx.tenantId },
  }),
  // includeBudget defaults to false whenever resolveQuery is configured.
});

export const handleUsage = createUsageHandler({
  service: usageService,
  authorize: verifySession,
});

// Client side:
export const usageClient = createUsageClient({
  endpoint: usageEndpoints("/api").usage,
});
export { isUsageSnapshot };
```

## Custom streams: `createSSEResponse`

Build your own SSE endpoint with heartbeats and disconnect handling:

```ts
import { createSSEResponse } from "@pelen/kit/chat/server";

export function GET(request: Request) {
  return createSSEResponse({
    signal: request.signal,
    onStream: async (writer) => {
      writer.send({ type: "delta", text: "Hello" });
      writer.send({ type: "done", finishReason: "stop" });
    },
  });
}
```

## Client transports

A Chat Transport is a function `(request, signal) => AsyncIterable<ChatEvent>`.

```ts
import { scriptedReply, scriptedTransport, sseTransport } from "@pelen/kit/chat";

// Production: POSTs to your createChatHandler endpoint.
const live = sseTransport({ url: "/api/chat" });

// Docs, demos, and tests: deterministic replies with no backend and no API keys.
const demo = scriptedTransport({
  script: (req) => scriptedReply(`You asked: ${req.message.content}`, { chunkSize: 6, statusLabel: "Thinking…" }),
});
```

Every live chat preview on this site runs on `scriptedTransport`.

To drive `createChatHandler` end to end against a real router with scripted providers, use `runChatTurn` from the [Testing kit](/testing).

## Reducer

`reduceChat(state, event)` is a pure function that turns Chat Events into `UiMessage[]`. Use it from any framework; SolidJS apps get it wrapped by `createPelenChat` from `@pelen/kit/ui`.

```ts continue
import { initialChatState, reduceChat, streamChat } from "@pelen/kit/chat";

let state = initialChatState();
for await (const event of streamChat({ message: { content: "Hi" } }, { transport: live, signal: new AbortController().signal })) {
  state = reduceChat(state, event);
}
```

## SolidJS

Pass `showUsage` on `<ChatPanel>` or `<ChatSidebar>` (default `false`) to display opt-in per-message `<CostBadge>` pills and a compact Chat Session usage summary above the composer:

```tsx
import { sseTransport } from "@pelen/kit/chat";
import { ChatPanel, createPelenChat } from "@pelen/kit/ui";

export function Assistant() {
  const chat = createPelenChat({ transport: sseTransport({ url: "/api/chat" }) });
  return <ChatPanel chat={chat} title="Assistant" showUsage suggestions={["What can you do?"]} />;
}
```
