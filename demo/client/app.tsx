import { A, Route, Router, useLocation, useNavigate } from "@solidjs/router";
import {
  Alert,
  AppShell,
  Badge,
  ChatLauncher,
  ChatPanel,
  ChatSidebar,
  IconCheck,
  IconCode,
  IconCpu,
  IconDatabase,
  IconGitBranch,
  IconImage,
  IconMessage,
  IconMonitor,
  IconSliders,
  IconSparkles,
  SystemStatusStrip,
  Toaster,
  type NavItem,
  type ShellLink,
} from "@pelen/kit/ui";
import { createSignal, Show, type ParentProps } from "solid-js";
import { DEMO_PROPOSAL_PROMPT } from "../chat-card-prompts.js";
import { ChatProvider, useDemoChat } from "./chat-context.js";
import { demoChatRenderers } from "./chat-renderers.js";
import { Assets } from "./pages/assets.js";
import { Assistant } from "./pages/assistant.js";
import { Components } from "./pages/components.js";
import { Dashboard } from "./pages/dashboard.js";
import { Evals } from "./pages/evals.js";
import { Icons } from "./pages/icons.js";
import { Operations } from "./pages/operations.js";
import { Settings } from "./pages/settings.js";
import { Telemetry } from "./pages/telemetry.js";
import { UsagePage } from "./pages/usage.js";
import { TelemetryProvider, useDemoTelemetry } from "./telemetry-context.js";

const nav: NavItem[] = [
  { href: "/", label: "Dashboard", icon: IconMonitor, match: "exact" },
  { href: "/assistant", label: "Assistant", icon: IconMessage },
  { href: "/evals", label: "Evals", icon: IconCheck },
  { href: "/assets", label: "Assets", icon: IconImage },
  { href: "/telemetry", label: "Telemetry", icon: IconCpu },
  { href: "/operations", label: "Operations", icon: IconGitBranch },
  { href: "/icons", label: "Icons", icon: IconSparkles },
  { href: "/components", label: "Components", icon: IconCode },
  { href: "/usage", label: "Usage", icon: IconDatabase },
  { href: "/settings", label: "AI Settings", icon: IconSliders },
];

const RouterLink: ShellLink = props => (
  <A
    href={props.href}
    class={props.class}
    aria-current={props["aria-current"]}
    onClick={props.onClick}
  >
    {props.children}
  </A>
);

function Layout(props: ParentProps) {
  const location = useLocation();
  const navigate = useNavigate();
  const context = useDemoChat();
  const telemetry = useDemoTelemetry();
  const [drawer, setDrawer] = createSignal(false);
  const hideGlobalChat = () => {
    const normalized = location.pathname.replace(/\/+$/, "");
    return normalized === "/assistant" || normalized === "/evals";
  };
  const ModeBadge = () => (
    <Badge variant={context.mode() === "live" ? "success" : "secondary"}>
      {context.mode() === "live" ? "Live" : "Mock"}
    </Badge>
  );

  return (
    <AppShell
      brand={
        <span class="flex items-center gap-2">
          <span class="grid size-7 place-items-center rounded-md bg-primary font-bold text-primary-foreground">p</span>
          pelen <span class="text-xs font-normal text-muted-foreground">demo</span>
        </span>
      }
      nav={nav}
      currentPath={location.pathname}
      link={RouterLink}
      topbarActions={<ModeBadge />}
      footerStrip={
        <SystemStatusStrip
          telemetry={telemetry}
          variant="bar"
          onClick={() => navigate("/telemetry")}
        />
      }
    >
      <div class="mx-auto max-w-7xl space-y-5 p-4 md:p-8">
        <div class="hidden items-center justify-between text-xs text-muted-foreground md:flex">
          <span class="font-mono uppercase tracking-widest">Reference workspace</span>
          <ModeBadge />
        </div>
        <Show when={context.ready() && context.mode() === "mock"}>
          <Alert variant="info">
            Rich mock mode active — tRPC streaming, typed tools, media previews, and host telemetry work out of the box. Set ANTHROPIC_API_KEY, OPENAI_API_KEY, or OPENCODE_API_KEY for live providers.
          </Alert>
        </Show>
        {props.children}
      </div>
      <ChatLauncher open={drawer() && !hideGlobalChat()} hidden={hideGlobalChat()} onOpen={() => setDrawer(true)} />
      <ChatSidebar
        open={drawer() && !hideGlobalChat()}
        onClose={() => setDrawer(false)}
        expandHref="/assistant"
        link={RouterLink}
        onNewChat={context.newChat}
        renderers={demoChatRenderers}
        showUsage
      >
        <ChatPanel
          variant="drawer"
          chat={context.chat}
          composer={context.composer}
          onSend={context.onPanelSend}
          suggestions={[
            DEMO_PROPOSAL_PROMPT,
            "Show me a code example and generated media asset",
            "Read live host telemetry",
          ]}
        />
      </ChatSidebar>
      <Toaster />
    </AppShell>
  );
}

function Root(props: ParentProps) {
  return (
    <TelemetryProvider>
      <ChatProvider>
        <Layout>{props.children}</Layout>
      </ChatProvider>
    </TelemetryProvider>
  );
}

export function App() {
  return (
    <Router root={Root}>
      <Route path="/" component={Dashboard} />
      <Route path="/assistant" component={Assistant} />
      <Route path="/evals" component={Evals} />
      <Route path="/assets" component={Assets} />
      <Route path="/telemetry" component={Telemetry} />
      <Route path="/operations" component={Operations} />
      <Route path="/icons" component={Icons} />
      <Route path="/components" component={Components} />
      <Route path="/usage" component={UsagePage} />
      <Route path="/settings" component={Settings} />
    </Router>
  );
}
