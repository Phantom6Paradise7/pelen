---
name: pelen
description: Use when installing, scaffolding, or composing a full-stack TypeScript and SolidJS AI web app with pelen across its Entry Points.
---

# pelen

`pelen` is a single-package, opinionated full-stack TypeScript + SolidJS kit for AI-enabled web applications: quota-aware LLM routing, 18 built-in themes with syntax/elevation/motion tokens, streaming SSE chat, host hardware telemetry, multimodal AI evaluation, typed tRPC v11 RPC routers, and accessible SolidJS UI components.

## When to use

Use this skill when adding `@pelen/kit` to a project, choosing which of the 18 Entry Points to import (15 Web-standard, 3 Host Entry Points), wiring Tailwind v4 styles, or verifying package boundaries between server and browser bundles.

- API reference (generated from the published types, every export with examples): `https://pelen.dev/docs/api/index.md` (one page per Entry Point at `https://pelen.dev/docs/api/<entry>.md`, e.g. `chat-server`). Editor hovers carry the same TSDoc.
- Host API references for Node, Bun and Deno are `https://pelen.dev/docs/api/ai-fs.md`, `https://pelen.dev/docs/api/eval-fs.md` and `https://pelen.dev/docs/api/system-native.md`.

Load specialized skills for details:
- `pelen-themes` — 18 themes (3 core + 10 Omarchy + 5 editorial), Semantic/`--syn-*`/elevation/motion tokens, FOUC-free script
- `pelen-ai` — quota-aware router, providers, cooldowns, `UsageLedger`, `BudgetPolicy`, `defineTool`, `defineAgent`, prompts, guardrails
- `pelen-chat` — Chat Protocol SSE events (`media`, `custom`), `tokenizeCode`, `safeMediaUrl`, transports, reducer, `createChatEngine`, `createUsageService`, `@pelen/kit/rpc`
- `pelen-ui` — SolidJS primitives, 68 icons (`ICON_CATALOG`), `<AppShell>`, rich chat/media/voice, data/diff/chart components, `<EvalLab>`, telemetry cards, `<AiSettingsPanel>`, `<UsageCostPanel>`
- `pelen-eval` — multimodal eval workbench (`EvalStore`, `EvalTarget`, `EvalIngestionAdapter`, 15 scorers + `judge_panel`, Hard-Fail Invariant, Eval Copilot, `<EvalLab>`)
- `pelen-testing` — framework-free Testing Kit (`createTestRouter`, Scripted Providers, Test Clock, `expectRoutes`, seam fakes, `runChatTurn`)

## Install

To create a Starter App, run `npx @pelen/kit create my-app && cd my-app && npm run dev`. For Bun use `bunx --bun @pelen/kit create my-app` or append `--runtime bun` (plain `bunx` honors the Node shebang). For Deno use `deno run -A npm:@pelen/kit create my-app`. Without provider keys, Offline Mode streams a canned reply.

Server-only or non-Solid apps only need `@pelen/kit` (`openai` is the sole runtime dependency; all UI and RPC packages are optional `peerDependencies`):

```bash
npm install @pelen/kit
# or: bun add @pelen/kit | pnpm add @pelen/kit | yarn add @pelen/kit
```

For SolidJS + Tailwind v4 apps using `@pelen/kit/ui`, install the optional UI `peerDependencies`:

```bash
npm install @pelen/kit solid-js @kobalte/core clsx tailwind-merge class-variance-authority
# plus tailwindcss v4 in your app build
```

For typed tRPC v11 + Zod v4 RPC (`@pelen/kit/rpc` and `@pelen/kit/rpc/server`), install the optional RPC `peerDependencies`:

```bash
npm install zod @trpc/client @trpc/server
```

## Core API

Every Entry Point is a strict public subpath export:

| Entry Point | Target | Purpose |
| --- | --- | --- |
| `@pelen/kit` / `@pelen/kit/ai` | Server (Node, Bun, Deno) | Quota-aware LLM router (`pelen()`, providers, `memoryCooldownStore`, `UsageLedger`, `defineTool`, `defineAgent`, prompts, guardrails, `readEnv`, `credentialSource`) |
| `@pelen/kit/ai/fs` | Host (Node / Bun / Deno) | `fileCooldownStore`, `loadPromptFile`, `loadPromptDir`, `openCodeAuthFile` |
| `@pelen/kit/themes` | Browser / SSR / CSS | 18 themes (core, Omarchy, editorial), Semantic/Chart/Syntax/elevation/motion tokens, `initTheme`, `THEME_INLINE_SCRIPT` |
| `@pelen/kit/server` | Server (Fetch standard) | `createPelenServer`, `chatFeature`, `aiSettingsFeature` (with optional `ladder: true \| { store }` auto-wired to `chatFeature` on the same Router), `usageFeature` (`GET {basePath}/ai/usage`), `systemFeature`, `evalFeature`, `chatRoute` |
| `@pelen/kit/chat` | Isomorphic (Browser / Server) | Chat Protocol SSE framing (`MediaPart`, `CustomPart`), `tokenizeCode`, `safeMediaUrl`, `reduceChat`, `sseTransport`, `scriptedTransport`, `usageEndpoints`, `createUsageClient`, `isUsageSnapshot` |
| `@pelen/kit/chat/server` | Server (Node, Bun, Deno) | `createChatEngine` and `createChatHandler` with `onTurnStart`, `toolCustomResult`, `createChatSessionsHandler`, `createHonoChatRoute`, `createAiSettingsService`, `createAiSettingsHandler`, `createUsageService`, `createUsageHandler`, `memorySessionStore` |
| `@pelen/kit/system` | Isomorphic (Browser / Server) | Hardware telemetry types (`SystemSnapshot`), formatters (`formatGib`, `formatBytesPerSec`), `createTelemetryHistory`, `sseSystemTelemetryClient` |
| `@pelen/kit/system/server` | Server (Node, Bun, Deno) | `createSystemSampler` (requires a `probe`), `createSystemHandler`, `createSystemSSEHandler` |
| `@pelen/kit/system/native` | Host (Node / Bun / Deno) | `createNativeSystemSampler`, `createNativeSystemProbe` |
| `@pelen/kit/eval` | Isomorphic (Browser / Server) | Eval types, `safeArtifactUrl`, Eval Protocol SSE (`x-pelen-eval: 1`), `reduceEvalRun`, `computeRunMetrics`, `wilsonInterval95`, `computeConcordance`, `compareRuns`, `createEvalClient` |
| `@pelen/kit/eval/server` | Server (Node, Bun, Deno) | `memoryEvalStore`, `EvalTarget` helpers, `EvalIngestionAdapter`, 15 scorers (`createDefaultScorerRegistry`), `createEvalEngine`, `createEvalHandler`, `createEvalCopilotAgent` |
| `@pelen/kit/eval/fs` | Host (Node / Bun / Deno) | `fileEvalStore` |
| `@pelen/kit/rpc` | Isomorphic (optional `zod` + `@trpc/client`) | Zod v4 schemas (`ChatRequestSchema`, `UsageSnapshotSchema`, `SystemSnapshotSchema`, `EvalRunSchema`), `createPelenClient`, `trpcChatTransport`, `trpcAiSettingsClient`, `trpcUsageClient`, `trpcSystemTelemetryClient`, `trpcEvalClient`, `zodStructuredSchema` |
| `@pelen/kit/rpc/server` | Server (Node, Bun, Deno; optional `zod` + `@trpc/server`) | `createPelenTrpc`, `createPelenRouter`, `createChatTrpcRouter`, `createAiSettingsTrpcRouter`, `createUsageTrpcRouter`, `createSystemTrpcRouter`, `createEvalTrpcRouter`, `createPelenFetchHandler`, `createHonoTrpcRoute`, `zodChatTool` |
| `@pelen/kit/ui` | SolidJS Browser | 64+ UI components, 68 icons (`ICON_CATALOG`), `<AppShell>`, rich chat with a Chat Renderer Registry, media, `<CodeBlock>`, `<DataTable>`, `<SequenceCard>`, `<MetricCard>`, `<BarChart>`, `<DiffView>`, `<EvalLab>`, hardware telemetry cards, `<AiSettingsPanel>`, `<UsageCostPanel>`, `<CostBadge>` |
| `@pelen/kit/skills` | Tooling (Node, Bun, Deno) | Packaged Agent Skills (`PELEN_SKILLS`, `listSkills`, `getSkill`) |
| `@pelen/kit/testing` | Tests (Node, Bun, Deno) | Testing Kit: `createTestRouter`, `scriptedProvider`, `reply`, `fail`, `testClock`, `expectRoutes`, `collectStream`, seam fakes, `runChatTurn` |

Tailwind v4 stylesheet setup in your app CSS:

```css
@import "tailwindcss";
@import "@pelen/kit/themes/tailwind.css";
@import "@pelen/kit/ui/tailwind.css";
```

Programmatic skill discovery from `@pelen/kit/skills`:

```ts
import { getSkill, listSkills } from "@pelen/kit/skills";

const catalog = listSkills();
const uiGuide = getSkill("pelen-ui");
```

Pelen Server API reference: `https://pelen.dev/docs/api/server.md`.

Minimal full-stack wiring:

```ts
// server.ts
import { anthropic, memoryUsageLedger, openai, pelen } from "@pelen/kit/ai";
import { aiSettingsFeature, chatFeature, createPelenServer, usageFeature } from "@pelen/kit/server";

const router = pelen()
  .use(openai({ defaultModel: "gpt-6-luna" }))
  .use(anthropic({ defaultModel: "claude-sonnet-5-5" }))
  .fallback("openai", "anthropic")
  .usage(memoryUsageLedger())
  .build();

// Open for local development. Authenticate callers before deploying.
export const server = createPelenServer({
  router,
  chat: chatFeature(),
  settings: aiSettingsFeature({ ladder: true }),
  usage: usageFeature(),
});
```

Mount `server.fetch` under `/api`. On the same Router, `chatFeature()` automatically honors `aiSettingsFeature({ ladder: true | { store } })` overrides and Ladder Overrides unless `route`, `resolveRouting`, or `agent.route` is set. `usageFeature()` mounts `GET /api/ai/usage` independently (pass `resolveQuery` for tenant scoping). Add `authorize` and persistent stores for production. See https://pelen.dev/chat for low-level handlers.

```tsx
// app.tsx
import { ChatPanel, UsageCostPanel, createPelenChat } from "@pelen/kit/ui";

export function Assistant() {
  const chat = createPelenChat();
  return <ChatPanel chat={chat} title="Assistant" showUsage />;
}

export function UsageOverview() {
  return <UsageCostPanel />;
}
```

## Composition rules

- Always import from public subpath specifiers (`@pelen/kit`, `@pelen/kit/ai`, `@pelen/kit/ai/fs`, `@pelen/kit/themes`, `@pelen/kit/chat`, `@pelen/kit/server`, `@pelen/kit/chat/server`, `@pelen/kit/system`, `@pelen/kit/system/server`, `@pelen/kit/system/native`, `@pelen/kit/eval`, `@pelen/kit/eval/server`, `@pelen/kit/eval/fs`, `@pelen/kit/rpc`, `@pelen/kit/rpc/server`, `@pelen/kit/ui`, `@pelen/kit/skills`, `@pelen/kit/testing`).
- Keep Host Entry Points (`@pelen/kit/ai/fs`, `@pelen/kit/eval/fs`, `@pelen/kit/system/native`) out of edge bundles. Pass Workers bindings with `pelen({ env, providers })` and check your deployment against the local test coverage. Use the Node.js runtime on Vercel. On Bun, serve chat with `Bun.serve({ idleTimeout: 30, fetch })` (the 15 s heartbeat outlasts Bun's 10 s default). See https://pelen.dev/runtimes.
- Keep server code on `@pelen/kit/ai`, `@pelen/kit/server`, `@pelen/kit/chat/server`, `@pelen/kit/system/server`, `@pelen/kit/eval/server`, and `@pelen/kit/rpc/server`; none pulls `solid-js` or `@kobalte/core`.
- Keep `@trpc/*` and `zod` optional: non-RPC entrypoints never import them, and `@pelen/kit/rpc` client never imports `@trpc/server` at runtime.
- Keep persistence behind `CooldownStore`, `UsageLedger`, `ChatSessionStore`, `AiLadderStore`, `SystemProbe`, `EvalStore`, and AI settings override callbacks so your database stays decoupled.
- Load `THEME_INLINE_SCRIPT` in `<head>` and import `@pelen/kit/themes/tailwind.css` before `@pelen/kit/ui/tailwind.css`.
- Resolve provider API keys on the server only: an explicit `apiKey`, an Env Source (`process.env`, `Bun.env`, `Deno.env`, Workers `env` bindings) or a Credential Source (`credentialSource`, such as `openCodeAuthFile()` from `@pelen/kit/ai/fs`); never commit keys or expose them to browser bundles.
- Contributing to pelen itself: run `npm run build && npm run docs:check` so snippets, model IDs, Entry Point lists and skills stay in sync with the code.

## Anti-patterns

- Importing `@pelen/kit/ai`, `@pelen/kit/server`, `@pelen/kit/chat/server`, `@pelen/kit/system/server`, `@pelen/kit/eval/server`, or `@pelen/kit/rpc/server` inside browser components.
- Importing a Host Entry Point (`@pelen/kit/ai/fs`, `@pelen/kit/eval/fs`, `@pelen/kit/system/native`) from edge or browser bundles.
- Importing `fileCooldownStore`, prompt loaders or `fileEvalStore` from `@pelen/kit/ai` / `@pelen/kit/eval/server` (moved to Host Entry Points in 0.2).
- Importing `@pelen/kit/ui` in server-only or React bundles that do not install SolidJS optional `peerDependencies`.
- Deep-importing internal paths inside `@pelen/kit/dist/*` instead of documented Entry Points.
- Hardcoding hex color values in UI components instead of using `@pelen/kit/themes` Semantic Tokens and `--syn-*` syntax tokens.
- Forwarding raw upstream provider errors to chat, eval, or RPC clients instead of using `createChatHandler` / `createEvalHandler` / `toChatError` / `createPelenTrpc`.
