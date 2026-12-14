---
name: pelen-ui
description: Use when building SolidJS interfaces, AppShell layouts, 68 built-in icons, rich chat/media/voice panels, CodeBlock, DataTable, SequenceCard, hardware telemetry cards, or AI settings screens with @pelen/kit/ui.
---

# @pelen/kit/ui

`@pelen/kit/ui` is an accessible SolidJS 1.9 + `@kobalte/core` + Tailwind v4 UI kit providing 64+ components: core primitives, 68 geometric icons (`ICON_CATALOG`), `<AppShell>`, rich chat (`<ChatLauncher>`, `<ChatSidebar>`, `<ChatPanel>`, `<ChatComposer>`, `<ChatActivityIndicator>`, `createVoiceRecorder`), media & code (`<CodeBlock>`, `<AudioPlayer>`, `<VideoPlayer>`, `<ImageViewer>`, `<MediaCard>`, `<AssetGrid>`), data & comparison (`<DataTable>`, `<SequenceCard>`, `<MetricCard>`, `<ProgressBar>`, `<BarChart>`, `<DiffView>`, `<CompareBar>`), hardware telemetry cards (`createSystemTelemetry`, `<SystemStatusStrip>`, `<CpuCard>`, `<GpuCard>`, `<RamCard>`, `<DiskCard>`), `<AiSettingsPanel>`, and the `<EvalLab>` evaluation workspace (`createEvalLab`).

## When to use

Use this skill when composing SolidJS pages with `@pelen/kit/ui`, wiring `createPelenChat` to `sseTransport`, `trpcChatTransport`, or `scriptedTransport`, embedding the floating assistant drawer with voice recording and inline media, displaying syntax-highlighted code, KPI metrics, bar charts, diffs, video players, step sequences, live hardware telemetry from `@pelen/kit/system`, or the full `<EvalLab>` workspace from `@pelen/kit/eval`.

API reference: `https://pelen.dev/docs/api/ui.md`.

## Install

```bash
npm install @pelen/kit solid-js @kobalte/core clsx tailwind-merge class-variance-authority
# or: bun add @pelen/kit solid-js @kobalte/core clsx tailwind-merge class-variance-authority
```

Import the Tailwind v4 bridges in your app CSS:

```css
@import "tailwindcss";
@import "@pelen/kit/themes/tailwind.css";
@import "@pelen/kit/ui/tailwind.css";
```

## Core API

### Core UI Primitives & 68 Icons

- Actions & status: `Button`, `IconButton` (requires `label`), `Badge`, `Alert`, `EmptyState`, `Skeleton`, `Spinner`, `Separator`, `Kbd`, `ProgressBar` (single-value or stacked segments), `Toast` (`Toaster` + `toast`).
- Forms: `Input`, `Textarea`, `Label`, `Field`, `Select`, `Switch`, `Checkbox`.
- Surfaces & overlays: `Card` (`CardHeader`, `CardTitle`, `CardDescription`, `CardContent`, `CardFooter`), `Tabs` (`TabsList`, `TabsTrigger`, `TabsContent`), `Table` (`TableHeader`, `TableBody`, `TableRow`, `TableHead`, `TableCell`, `TableCaption`), `Dialog`, `Sheet`, `Popover`, `DropdownMenu`, `Tooltip`.
- Icons (`68` built-in geometric SolidJS icons): import named icons (`IconCpu`, `IconSparkles`, `IconMic`, etc.), inspect `ICON_CATALOG`, or author custom icons with `createIcon`.

### Shell, Rich Chat, Media, Data, Sequence, Telemetry, Usage & Eval Lab

- Shell & theme: `AppShell`, `SidebarNav`, `MobileTopbar`, `PageHeader`, `ThemeSwitcher`, `createTheme`, `cn`.
- Chat & voice: `createPelenChat`, `ChatLauncher`, `ChatSidebar`, `ChatPanel`, `ChatComposer`, `ChatActivityIndicator`, `createVoiceRecorder`, `ChatThread`, `ChatMessage`, `ChatSessionList`, `AttachmentStrip`, `ToolCallPill`, `Markdown` (`safeHref`). Pass `showUsage` on `ChatSidebar`, `ChatPanel`, `ChatThread`, or `ChatMessage` (default `false`) for opt-in `CostBadge` pills and a session usage summary above the composer.
- Code & media: `CodeBlock` (`tokenizeCode` + `--syn-*`), `AudioPlayer`, `VideoPlayer` (`safeArtifactUrl`, ±1 frame stepping), `ImageViewer`, `MediaCard`, `AssetGrid`.
- Data & comparison: `DataTable`, `SequenceCard`, `MetricCard`, `BarChart`, `DiffView`, `CompareBar`.
- Telemetry (`@pelen/kit/system` + `@pelen/kit/ui`): `createSystemTelemetry`, `SystemStatusStrip`, `HardwareCard`, `Sparkline`, `CpuCard`, `GpuCard`, `RamCard`, `DiskCard`.
- AI Settings & Usage Cost: `AiSettingsPanel` (`endpoint`, `client`, or controlled `snapshot` + `ladderClient`/`onLadderSaved`), `FallbackLadderEditor`, `ModelPicker`, `ProviderStatusList`, `createAiSettings`, `UsageCostPanel` (`24h`/`7d`/`30d`/`all` ranges, KPIs, Budget Policy bars, provider/model/scope breakdowns), `CostBadge` (estimated USD + compact tokens, `costIncomplete` disclosure), `createUsageCost`, `formatCostUsd`, `formatTokenCount`. Target precedence for `UsageCostPanel`/`createUsageCost` is `controller` > `client` > `endpoint` > `apiBase` > `PelenApiProvider` > `"/api/ai/usage"`.
- Eval Lab (`@pelen/kit/eval` + `@pelen/kit/ui`): `createEvalLab`, `EvalLab` (Overview, Datasets, Scorers, Runs, Compare, optional Eval Copilot via `copilotTransport`). Overview, Run Workspace, Case Inspector, and Compare show target, scorer/judge, and combined spend (`costUsd`, `scorerUsage`, `combinedUsage`) with partial-pricing indicators for `costIncomplete`.

### Pelen API Context

Wrap your app in `<PelenApiProvider apiBase="/api">` and create controllers in descendants (captured once; read via `usePelenApi()` / `pelenEndpoints(usePelenApi()?.apiBase)`). Explicit transport/client/endpoint/`apiBase` options win. Without a target, `createPelenChat()`, `createAiSettings()`, and `createUsageCost()` default to `/api`; `createSystemTelemetry` and `AiSettingsPanel` stay idle (controlled `AiSettingsPanel` under a provider requires a defined `snapshot`).

### Full Composition Example

```tsx
import { createSignal } from "solid-js";
import {
  AiSettingsPanel,
  AppShell,
  ChatLauncher,
  ChatPanel,
  ChatSidebar,
  CodeBlock,
  CpuCard,
  DataTable,
  ICON_CATALOG,
  PelenApiProvider,
  SequenceCard,
  SystemStatusStrip,
  Toaster,
  createPelenChat,
  createSystemTelemetry,
  createVoiceRecorder,
} from "@pelen/kit/ui";

export function WorkspaceApp() {
  return <PelenApiProvider apiBase="/api"><Workspace /></PelenApiProvider>;
}

function Workspace() {
  const [chatOpen, setChatOpen] = createSignal(false);
  const chat = createPelenChat();
  const voice = createVoiceRecorder({ onAudio: (blob) => console.log("audio", blob.size) });
  const telemetry = createSystemTelemetry();

  return (
    <>
      <AppShell
        brand={<span class="font-semibold">My App ({ICON_CATALOG.length} icons)</span>}
        nav={[
          { label: "Dashboard", href: "/" },
          { label: "AI Settings", href: "/settings/ai" },
        ]}
        currentPath="/"
      >
        <SystemStatusStrip telemetry={telemetry} variant="bar" />
        <CpuCard telemetry={telemetry} />
        <CodeBlock code="const ok = true;" language="ts" filename="app.ts" />
        <DataTable
          rows={[{ id: "1", name: "gallery", group: "editorial" }]}
          getRowId={(r) => r.id}
          columns={[
            { key: "name", header: "Theme", accessor: (r) => r.name, sortable: true },
            { key: "group", header: "Group", accessor: (r) => r.group },
          ]}
          searchable
        />
        <SequenceCard
          snapshot={{
            title: "Pipeline",
            status: "running",
            steps: [
              { id: "plan", label: "Plan", tone: "ok" },
              { id: "build", label: "Build", tone: "running" },
            ],
          }}
        />
        <AiSettingsPanel />
      </AppShell>

      <ChatLauncher open={chatOpen()} onOpen={() => setChatOpen(true)} />
      <ChatSidebar open={chatOpen()} onClose={() => setChatOpen(false)} title="Assistant" expandHref="/chat">
        <ChatPanel
          chat={chat}
          variant="drawer"
          composer={{
            voice: {
              state: voice.state(),
              elapsedMs: voice.elapsedMs(),
              levels: voice.levels(),
              onToggle: () => void voice.toggle(),
              onCancel: () => voice.cancel(),
            },
            placeholder: "Ask anything...",
          }}
        />
      </ChatSidebar>
      <Toaster />
    </>
  );
}
```

### Chat Renderer Registry

`ChatSidebar`, `ChatPanel`, `ChatThread`, and `ChatMessage` accept `ChatRendererProps`.

| Prop | Purpose |
| --- | --- |
| `renderers` | Renders `CustomPart` values by their namespaced kind, such as `demo.job`. |
| `toolRenderers` | Renders inline tool parts by tool name. |
| `renderMedia` | Renders sanitized image groups or single video and audio segments. Return `null` or `undefined` to use the built-in media view. |
| `onAction` | Handles application actions with the originating session and message IDs. |

`ChatSidebar` shares options via context; descendants override by own key (including explicit `undefined`). Read `part.data` reactively so same-ID updates preserve the mounted card. `<ErrorBoundary>` isolates renderer throws: unknown/failed custom cards show “Unsupported chat card,” and failed tool/media renderers fall back to built-in views.

`ctx.send(text)` returns `false` on blank input, while streaming, or without a handler; `ctx.act({ name, data })` returns `false` without `onAction`. Both propagate rejections.

```tsx
import type { CustomPart } from "@pelen/kit/chat";
import { ChatPanel, ChatSidebar, type ChatRendererMap, type PelenChat } from "@pelen/kit/ui";

const cards: ChatRendererMap<CustomPart> = {
  "demo.job": (part, ctx) => {
    const percent = () => {
      const data = part.data;
      return data && typeof data === "object" && "pct" in data && typeof data.pct === "number"
        ? data.pct
        : 0;
    };
    return (
      <>
        <progress aria-label="Job progress" max={100} value={percent()} />
        <button type="button" onClick={() => void ctx.act({ name: "check-job", data: part.id }).catch(console.error)}>
          Check status
        </button>
      </>
    );
  },
};

export function JobChatDrawer(props: { chat: PelenChat; open: boolean; onClose: () => void }) {
  return (
    <ChatSidebar
      open={props.open}
      onClose={props.onClose}
      renderers={cards}
      onAction={async ({ name, data }) => {
        if (name === "check-job" && typeof data === "string") {
          await props.chat.send(`Check the status of job ${data}`);
        }
      }}
    >
      <ChatPanel chat={props.chat} variant="drawer" />
    </ChatSidebar>
  );
}
```

## Composition rules

- Pass `variant="drawer"` to `<ChatPanel>` inside `<ChatSidebar>`, `"page"` on `/chat` routes, and `"panel"` for cards.
- Hide `<ChatLauncher hidden={isFullChatRoute()} ... />` on full-page chat routes.
- Pass your router's link via `link` (`ShellLink`) on `<AppShell>` and `<ChatSidebar>`.
- Mount `<Toaster />` once near the root when calling `toast(...)`.
- Adapt `createVoiceRecorder()` into `ComposerVoice` for `<ChatComposer>` / `<ChatPanel>`'s `composer.voice` prop (`state`, `elapsedMs`, `levels`, `onToggle`, `onCancel`).
- Share one `createSystemTelemetry(...)` controller across telemetry cards so the page holds one stream.

## Anti-patterns

- Calling `createPelenChat(...)`, `createVoiceRecorder(...)`, or `createSystemTelemetry(...)` inline inside JSX instead of once in the component body.
- Importing `@pelen/kit/ui` on the server or in React projects without SolidJS optional `peerDependencies`.
- Hardcoding colors in custom classes instead of using `cn(...)` with `@pelen/kit/themes` Semantic Tokens (`bg-card`, `text-foreground`, `border-border`) and `--syn-*` syntax tokens.
- Passing unsanitized HTML or unvalidated media URLs when `<Markdown>` (`safeHref`) and `safeMediaUrl` already sanitize them.
