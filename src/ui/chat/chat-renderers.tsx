import { createContext, createMemo, useContext, type JSX } from "solid-js";
import type {
  ChatJsonValue,
  ChatUsage,
  CustomPart,
  MediaPart,
  ToolPart,
} from "../../chat/index.js";

/** Chat Session and message IDs identifying the origin of a renderer action. */
export interface ChatRenderIds {
  /** Current session ID, if available. */
  readonly sessionId: string | undefined;
  /** ID of the message containing the rendered part. */
  readonly messageId: string;
}

/** An application-defined action requested by a renderer. */
export interface ChatRenderAction {
  /** Action name recognized by the host. */
  readonly name: string;
  /** JSON data passed to the host with the action. @default undefined */
  readonly data?: ChatJsonValue;
}

/** Message identity and interaction methods available to a chat renderer. */
export interface ChatRenderContext extends ChatRenderIds {
  /**
   * Sends a trimmed text follow-up through the host or panel.
   * @param text - Follow-up text.
   * @returns Resolves to `true` when the send handler completes, or `false` for blank
   * text, a missing handler or a streaming {@link ChatPanel} handling the send.
   * @remarks Rejects if the selected handler throws or rejects. A local message or
   * thread handler takes precedence over the panel and controls its own busy state.
   */
  send(text: string): Promise<boolean>;
  /**
   * Dispatches an application-defined action with the current message IDs.
   * @param action - Action to dispatch.
   * @returns Resolves to `true` when the handler completes or `false` if none is configured.
   * @remarks Rejects if the action handler throws or rejects.
   */
  act(action: ChatRenderAction): Promise<boolean>;
}

/**
 * Renders an inline chat part with access to message actions.
 *
 * The renderer receives `(part, ctx)` and returns a Solid `JSX.Element`. For a Custom
 * Part, `part` is a reactive view of the current snapshot. Read `part.data` inside
 * JSX or a reactive computation to observe updates. Renderer setup runs untracked.
 * Tool fields and image gallery items are reactive too. The {@link ChatRenderContext}
 * argument `ctx` provides the message and session IDs, `send` and `act`.
 *
 * @typeParam Part - Custom Part, tool part or sanitized media segment accepted by this renderer.
 * @example
 * ```tsx
 * import type { CustomPart } from "@pelen/kit/chat";
 * import type { ChatPartRenderer } from "@pelen/kit/ui";
 *
 * const status: ChatPartRenderer<CustomPart> = (part, ctx) => (
 *   <button onClick={() => void ctx.act({ name: "inspect", data: part.id })}>
 *     {typeof part.data === "string" ? part.data : "Inspect job"}
 *   </button>
 * );
 * ```
 */
export type ChatPartRenderer<Part> = (part: Part, ctx: ChatRenderContext) => JSX.Element;

/**
 * Chat Renderer Registry entries keyed by Custom Part kind or tool name.
 *
 * Only own enumerable keys are merged. A local entry overrides the inherited
 * entry for the same key, leaving other inherited renderers available.
 * @typeParam Part - Part accepted by registry entries.
 */
export type ChatRendererMap<Part> = Readonly<Partial<Record<string, ChatPartRenderer<Part>>>>;

/** Sanitized group of images or a single video or audio item passed to a media renderer. */
export type ChatMediaSegment =
  | {
      /** Discriminator for a gallery of adjacent images. */
      readonly kind: "image";
      /** Images in display order, updated as the gallery grows. */
      readonly items: readonly MediaPart[];
    }
  | {
      /** Playback mode for a single media item. */
      readonly kind: "video" | "audio";
      /** Audio or video with a validated source URL and any unsafe poster removed. */
      readonly item: MediaPart;
    };

/**
 * Chat Renderer Registry, usage visibility and action handler shared by chat surfaces.
 *
 * {@link ChatSidebar}, {@link ChatPanel}, {@link ChatThread} and {@link ChatMessage}
 * inherit enclosing settings. Renderer maps merge by key. The nearest media renderer,
 * action handler and `showUsage` flag take precedence; an explicit `showUsage={false}`
 * overrides an inherited `true`.
 */
export interface ChatRendererProps {
  /**
   * Custom Part renderers keyed by namespaced kind. Missing or throwing renderers
   * show an unsupported card with the kind and no payload.
   * @default undefined — inherit the enclosing map.
   */
  renderers?: ChatRendererMap<CustomPart>;
  /**
   * Inline renderers keyed by tool name, active even with `showToolDetails` off.
   * A rendering error falls back to {@link ToolCallPill}.
   * @default undefined — inherit the enclosing map.
   */
  toolRenderers?: ChatRendererMap<ToolPart>;
  /**
   * Renderer for a sanitized gallery, video or audio segment. A nullish return
   * value or rendering error selects the built-in view.
   * @default undefined — inherit the enclosing renderer or use the built-in view.
   */
  renderMedia?: ChatPartRenderer<ChatMediaSegment>;
  /**
   * Called by `ctx.act` with the application-defined `action` (name and optional JSON
   * data) and `ids` (originating message ID and session ID, if available).
   * @default undefined — inherit the enclosing handler, if any.
   */
  onAction?: (action: ChatRenderAction, ids: ChatRenderIds) => void | Promise<void>;
  /**
   * Shows estimated cost and token usage badges on completed assistant messages and a
   * compact Chat Session usage summary in {@link ChatPanel}. Inherited by descendant
   * chat surfaces; pass `false` explicitly to override an enclosing `true`.
   * @default false
   */
  showUsage?: boolean;
}

type Send = ChatRenderContext["send"];

interface RendererOptions {
  readonly renderers: ChatRendererProps["renderers"];
  readonly toolRenderers: ChatRendererProps["toolRenderers"];
  readonly renderMedia: ChatRendererProps["renderMedia"];
  readonly onAction: ChatRendererProps["onAction"];
  readonly showUsage: boolean;
  readonly send: Send | undefined;
}

const ChatRenderersContext = createContext<RendererOptions>();

function mergeRenderers<Part>(
  parent: ChatRendererMap<Part> | undefined,
  local: ChatRendererMap<Part> | undefined,
): ChatRendererMap<Part> | undefined {
  if (local === undefined) {
    return parent;
  }
  const merged: Record<string, ChatPartRenderer<Part> | undefined> = Object.create(null);
  for (const map of [parent, local]) {
    if (map !== undefined) {
      for (const key of Object.keys(map)) {
        merged[key] = map[key];
      }
    }
  }
  return merged;
}

export function lookupRenderer<Part>(
  map: ChatRendererMap<Part> | undefined,
  key: string,
): ChatPartRenderer<Part> | undefined {
  if (map !== undefined && Object.hasOwn(map, key)) {
    const renderer = map[key];
    if (typeof renderer === "function") {
      return renderer;
    }
  }
  return undefined;
}

export function useChatRendererOptions(
  local: ChatRendererProps,
  localSend?: () => Send | undefined,
): RendererOptions {
  const parent = useContext(ChatRenderersContext);
  const renderers = createMemo(() => mergeRenderers(parent?.renderers, local.renderers));
  const toolRenderers = createMemo(() => mergeRenderers(parent?.toolRenderers, local.toolRenderers));
  return {
    get renderers() {
      return renderers();
    },
    get toolRenderers() {
      return toolRenderers();
    },
    get renderMedia() {
      return local.renderMedia ?? parent?.renderMedia;
    },
    get onAction() {
      return local.onAction ?? parent?.onAction;
    },
    get showUsage() {
      return local.showUsage ?? parent?.showUsage ?? false;
    },
    get send() {
      return localSend?.() ?? parent?.send;
    },
  };
}

export function useShowUsage(local: ChatRendererProps): () => boolean {
  const parent = useContext(ChatRenderersContext);
  return () => local.showUsage ?? parent?.showUsage ?? false;
}

function isUsableNonNegative(value: number | undefined): value is number {
  return value !== undefined && Number.isFinite(value) && value >= 0;
}

export interface ResolvedChatUsageDisplay {
  readonly costUsd?: number;
  readonly tokens?: number;
  readonly costIncomplete?: boolean;
}

export function resolveChatUsageDisplay(
  usage: ChatUsage | undefined,
): ResolvedChatUsageDisplay | undefined {
  if (usage === undefined) {
    return undefined;
  }
  const costUsd = isUsableNonNegative(usage.estimatedCostUsd)
    ? usage.estimatedCostUsd
    : undefined;

  let tokens: number | undefined;
  if (isUsableNonNegative(usage.totalTokens)) {
    tokens = usage.totalTokens;
  } else {
    const hasInput = isUsableNonNegative(usage.inputTokens);
    const hasOutput = isUsableNonNegative(usage.outputTokens);
    if (hasInput && hasOutput) {
      const sum = usage.inputTokens! + usage.outputTokens!;
      tokens = Number.isFinite(sum) ? sum : undefined;
    } else if (hasInput) {
      tokens = usage.inputTokens;
    } else if (hasOutput) {
      tokens = usage.outputTokens;
    }
  }

  if (costUsd === undefined && tokens === undefined) {
    return undefined;
  }

  return {
    ...(costUsd !== undefined ? { costUsd } : {}),
    ...(tokens !== undefined ? { tokens } : {}),
    ...(usage.costIncomplete === true ? { costIncomplete: true } : {}),
  };
}

export function ChatRendererScope(props: {
  options: ChatRendererProps;
  send?: Send | undefined;
  children: JSX.Element;
}): JSX.Element {
  const options = useChatRendererOptions(props.options, () => props.send);
  return (
    <ChatRenderersContext.Provider value={options}>
      {props.children}
    </ChatRenderersContext.Provider>
  );
}

export function UnsupportedChatCard(props: { kind: string }): JSX.Element {
  return (
    <div
      role="region"
      aria-label="Unsupported chat card"
      class="rounded-md border border-border bg-muted/50 px-3 py-2"
    >
      <p>Unsupported chat card</p>
      <span class="font-mono text-xs text-muted-foreground">{props.kind}</span>
    </div>
  );
}
