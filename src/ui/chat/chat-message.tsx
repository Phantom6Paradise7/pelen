import {
  createMemo, createSignal, ErrorBoundary, For, Match, onCleanup, Show, Switch, untrack, type JSX,
} from "solid-js";
import { messageText, type TextPart, type ToolPart, type UiMessage } from "../../chat/index.js";
import { CostBadge } from "../ai/cost-badge.js";
import { cn } from "../cn.js";
import { IconAlert, IconCheck, IconCopy, IconRefresh } from "../icons.js";
import { AudioPlayer } from "../media/audio-player.js";
import { ImageViewer, type ImageViewerItem } from "../media/image-viewer.js";
import { Alert, AlertDescription } from "../primitives/alert.js";
import { Button } from "../primitives/button.js";
import {
  groupAssistantParts,
  type GroupedAssistantSegment,
} from "./assistant-segments.js";
import { ChatActivityIndicator } from "./chat-activity-indicator.js";
import { AssistantImageGallery, UserAttachmentList } from "./chat-media.js";
import {
  lookupRenderer,
  resolveChatUsageDisplay,
  UnsupportedChatCard,
  useChatRendererOptions,
  type ChatMediaSegment,
  type ChatPartRenderer,
  type ChatRenderContext,
  type ChatRendererProps,
} from "./chat-renderers.js";
import { Markdown } from "./markdown.js";
import { ToolCallPill } from "./tool-call-pill.js";

/** Props for {@link ChatMessage}. */
export interface ChatMessageProps extends ChatRendererProps {
  /** User bubble or assistant turn with text, reasoning, media, tools and Custom Parts. */
  message: UiMessage;
  /** Session ID passed to part renderers. @default undefined */
  sessionId?: string;
  /**
   * Receives the trimmed `text` when a renderer sends a nonblank follow-up.
   * @default undefined — use the enclosing send handler, if any.
   */
  onSend?: (text: string) => void | Promise<void>;
  /** Receives the assistant message ID on retry (retryable errors) or regeneration (non-streaming messages with text). */
  onRetry?: (id: string) => void;
  /** Called with the message text after "Copy message" writes it to the clipboard. */
  onCopy?: (text: string) => void;
  /** Overrides rendering of assistant text parts (defaults to {@link Markdown}). */
  renderContent?: (part: TextPart, message: UiMessage) => JSX.Element;
  /** Inline {@link ToolCallPill} cards for tools without a registered renderer. @default false */
  showToolDetails?: boolean;
  /** Live human-readable activity label displayed in {@link ChatActivityIndicator} while streaming. */
  activityLabel?: string;
  /** Additional classes merged onto the root element. */
  class?: string;
}

const COPIED_RESET_MS = 1500;

function RenderPart<Part>(props: {
  part: Part;
  context: ChatRenderContext;
  renderer: ChatPartRenderer<Part> | undefined;
  fallback: () => JSX.Element;
  fallbackOnNull?: boolean;
}): JSX.Element {
  const renderErrorFallback = (error: unknown): JSX.Element => {
    // Solid logs caught errors for fallbacks without an error parameter.
    void error;
    return props.fallback();
  };
  // Give the renderer the same untracked setup as a Solid component.
  return (
    <Show when={props.renderer} keyed fallback={props.fallback()}>
      {(renderer) => (
        <ErrorBoundary fallback={renderErrorFallback}>
          {untrack(() => {
            const output = renderer(props.part, props.context);
            return props.fallbackOnNull ? output ?? props.fallback() : output;
          })}
        </ErrorBoundary>
      )}
    </Show>
  );
}

function UserMessage(props: ChatMessageProps): JSX.Element {
  const text = (): string => messageText(props.message);
  return (
    <div
      data-role="user"
      class={cn(
        "ml-auto w-fit max-w-[85%] rounded-2xl bg-primary px-3 py-2 text-sm text-primary-foreground",
        props.class,
      )}
    >
      <Show when={text().length > 0}>
        <p class="whitespace-pre-wrap break-words">{text()}</p>
      </Show>
      <Show when={props.message.attachments && props.message.attachments.length > 0 ? props.message.attachments : undefined}>
        {(attachments) => <UserAttachmentList attachments={attachments()} />}
      </Show>
    </div>
  );
}

function AssistantMessage(props: ChatMessageProps): JSX.Element {
  const options = useChatRendererOptions(props);
  const context: ChatRenderContext = {
    get sessionId() {
      return props.sessionId;
    },
    get messageId() {
      return props.message.id;
    },
    async send(text) {
      const content = text.trim();
      if (content.length === 0) return false;
      const onSend = props.onSend;
      if (onSend === undefined) {
        return options.send?.(content) ?? false;
      }
      await onSend(content);
      return true;
    },
    async act(action) {
      const onAction = options.onAction;
      if (onAction === undefined) return false;
      await onAction(action, { sessionId: context.sessionId, messageId: context.messageId });
      return true;
    },
  };
  const [copied, setCopied] = createSignal(false);
  const [viewerOpen, setViewerOpen] = createSignal(false);
  const [viewerImages, setViewerImages] = createSignal<readonly ImageViewerItem[]>([]);
  const [viewerIndex, setViewerIndex] = createSignal(0);

  let resetTimer: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;
  onCleanup(() => {
    disposed = true;
    clearTimeout(resetTimer);
  });

  const text = (): string => messageText(props.message);
  const isStreaming = (): boolean => props.message.status === "streaming";
  const hasToolRenderer = (name: string): boolean =>
    lookupRenderer(options.toolRenderers, name) !== undefined;
  const toolParts = createMemo<readonly ToolPart[]>(() =>
    props.message.parts.filter(
      (part): part is ToolPart => part.type === "tool" && !hasToolRenderer(part.name),
    ),
  );
  let prevMessageId: string | undefined;
  let prevSessionId: string | undefined;
  const segments = createMemo<GroupedAssistantSegment[]>((prev) => {
    const currentId = props.message.id;
    const sessionId = props.sessionId;
    const reusable = prevMessageId === currentId && prevSessionId === sessionId ? prev : undefined;
    prevMessageId = currentId;
    prevSessionId = sessionId;
    return groupAssistantParts(
      props.message.parts, Boolean(props.showToolDetails), reusable, hasToolRenderer,
    );
  });

  const openViewer = (images: readonly ImageViewerItem[], index: number): void => {
    setViewerImages(images);
    setViewerIndex(index);
    setViewerOpen(true);
  };

  const handleMarkdownImageClick = (url: string, alt: string): void => {
    openViewer([{ url, alt }], 0);
  };

  // Reports the copy and shows feedback only once the clipboard write succeeded.
  const copy = async (): Promise<void> => {
    const value = text();
    const clipboard = (globalThis as { navigator?: { clipboard?: Partial<Clipboard> } }).navigator?.clipboard;
    if (typeof clipboard?.writeText !== "function") {
      return;
    }
    try {
      await clipboard.writeText(value);
    } catch {
      // Denied, insecure context or unavailable: no success feedback.
      return;
    }
    if (disposed) {
      return;
    }
    props.onCopy?.(value);
    if (disposed) {
      return;
    }
    setCopied(true);
    clearTimeout(resetTimer);
    resetTimer = setTimeout(() => setCopied(false), COPIED_RESET_MS);
  };

  const showCalmIndicator = (): boolean =>
    !props.showToolDetails && (isStreaming() || toolParts().length > 0);
  const usageDisplay = createMemo(() => {
    if (!options.showUsage || props.message.status !== "done") {
      return undefined;
    }
    return resolveChatUsageDisplay(props.message.usage);
  });
  const routeModel = (): string | undefined => {
    const model = props.message.route?.model?.trim();
    return model && model.length > 0 ? model : undefined;
  };

  return (
    <div
      data-role="assistant"
      class={cn("group flex w-full flex-col gap-1.5 text-sm text-foreground", props.class)}
    >
      <Show when={showCalmIndicator()}>
        <ChatActivityIndicator
          streaming={isStreaming()}
          {...(props.activityLabel !== undefined ? { label: props.activityLabel } : {})}
          steps={toolParts()}
        />
      </Show>

      <Show when={props.showToolDetails && isStreaming() && props.message.parts.length === 0}>
        <ChatActivityIndicator
          streaming
          {...(props.activityLabel !== undefined ? { label: props.activityLabel } : {})}
          steps={[]}
        />
      </Show>

      <Show when={isStreaming() && props.message.parts.length === 0 && !props.activityLabel}>
        <span class="sr-only">Assistant is thinking</span>
      </Show>

      <For each={segments()}>
        {(segment) => (
          <Switch>
            <Match when={segment.type === "text" ? segment : undefined}>
              {(seg) => (
                <>
                  {/* Match calls its child untracked, so read the renderer inputs inside the fragment. */}
                  {props.renderContent
                    ? props.renderContent(seg().part, props.message)
                    : <Markdown text={seg().part.text} onImageClick={handleMarkdownImageClick} />}
                </>
              )}
            </Match>
            <Match when={segment.type === "reasoning" ? segment : undefined}>
              {(seg) => (
                <details class="rounded-md border border-border bg-muted/50 px-2 py-1 text-xs text-muted-foreground">
                  <summary class="cursor-pointer select-none">Reasoning</summary>
                  <p class="mt-1 whitespace-pre-wrap">{seg().part.text}</p>
                </details>
              )}
            </Match>
            <Match when={segment.type === "custom" ? segment : undefined}>
              {(seg) => (
                <RenderPart
                  part={seg().part}
                  context={context}
                  renderer={lookupRenderer(options.renderers, seg().part.kind)}
                  fallback={() => <UnsupportedChatCard kind={seg().part.kind} />}
                />
              )}
            </Match>
            <Match when={segment.type === "tool" ? segment : undefined}>
              {(seg) => (
                <RenderPart
                  part={seg().part}
                  context={context}
                  renderer={lookupRenderer(options.toolRenderers, seg().part.name)}
                  fallback={() => <ToolCallPill part={seg().part} />}
                />
              )}
            </Match>
            <Match when={segment.type === "image-group" ? segment : undefined}>
              {(seg) => {
                const media: ChatMediaSegment = {
                  kind: "image",
                  get items() {
                    return seg().items.map((item) => item.part);
                  },
                };
                return (
                  <RenderPart
                    part={media}
                    context={context}
                    renderer={options.renderMedia}
                    fallback={() => <AssistantImageGallery items={seg().items} onOpen={openViewer} />}
                    fallbackOnNull
                  />
                );
              }}
            </Match>
            <Match when={segment.type === "video" ? segment : undefined}>
              {(seg) => (
                <RenderPart<ChatMediaSegment>
                  part={{ kind: "video", item: seg().part }}
                  context={context}
                  renderer={options.renderMedia}
                  fallback={() => (
                    <video
                      src={seg().src}
                      controls
                      playsinline
                      preload="metadata"
                      poster={seg().poster}
                      aria-label={seg().part.title ?? seg().part.alt ?? "Video"}
                      class="max-h-80 w-full rounded-lg border border-border bg-black/10"
                    />
                  )}
                  fallbackOnNull
                />
              )}
            </Match>
            <Match when={segment.type === "audio" ? segment : undefined}>
              {(seg) => (
                <RenderPart<ChatMediaSegment>
                  part={{ kind: "audio", item: seg().part }}
                  context={context}
                  renderer={options.renderMedia}
                  fallback={() => (
                    <AudioPlayer
                      src={seg().src}
                      variant="inline"
                      {...(seg().part.title !== undefined ? { title: seg().part.title } : {})}
                      {...(seg().part.durationSec !== undefined ? { durationSec: seg().part.durationSec } : {})}
                    />
                  )}
                  fallbackOnNull
                />
              )}
            </Match>
          </Switch>
        )}
      </For>

      <Show when={props.message.status === "aborted"}>
        <p class="text-xs italic text-muted-foreground">Stopped</p>
      </Show>

      <Show when={props.message.error}>
        {(error) => (
          <Alert variant="destructive">
            <IconAlert />
            <AlertDescription class="flex flex-wrap items-center justify-between gap-2">
              <span>{error().message}</span>
              <Show when={error().retryable ? props.onRetry : undefined}>
                {(onRetry) => (
                  <Button size="sm" variant="outline" onClick={() => onRetry()(props.message.id)}>
                    <IconRefresh size={14} />
                    Retry
                  </Button>
                )}
              </Show>
            </AlertDescription>
          </Alert>
        )}
      </Show>

      <Show when={usageDisplay()}>
        {(usage) => (
          <div class="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
            <CostBadge
              {...(usage().costUsd !== undefined ? { costUsd: usage().costUsd } : {})}
              {...(usage().tokens !== undefined ? { tokens: usage().tokens } : {})}
              {...(usage().costIncomplete ? { costIncomplete: true } : {})}
            />
            <Show when={routeModel()}>
              {(model) => (
                <span class="truncate font-mono text-[11px] text-muted-foreground">
                  {model()}
                </span>
              )}
            </Show>
          </div>
        )}
      </Show>

      <Show when={!isStreaming() && text().length > 0}>
        <div class="flex items-center gap-1 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100">
          <button
            type="button"
            aria-label="Copy message"
            data-copied={copied() ? "true" : undefined}
            onClick={() => void copy()}
            class="inline-flex size-7 cursor-pointer items-center justify-center rounded-md transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <Show when={copied()} fallback={<IconCopy size={14} />}>
              <IconCheck size={14} />
            </Show>
          </button>
          <Show when={props.onRetry}>
            {(onRetry) => (
              <button
                type="button"
                aria-label="Regenerate response"
                onClick={() => onRetry()(props.message.id)}
                class="inline-flex size-7 cursor-pointer items-center justify-center rounded-md transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <IconRefresh size={14} />
              </button>
            )}
          </Show>
          <span class="sr-only" aria-live="polite">
            {copied() ? "Copied" : ""}
          </span>
        </div>
      </Show>

      <Show when={viewerImages().length > 0}>
        <ImageViewer
          open={viewerOpen()}
          onOpenChange={setViewerOpen}
          images={viewerImages()}
          index={viewerIndex()}
          onIndexChange={setViewerIndex}
        />
      </Show>
    </div>
  );
}

/**
 * Renders a user bubble or an assistant message with Markdown, media, reasoning, activity and errors.
 *
 * Assistant messages use the local and inherited {@link ChatRendererProps} for
 * Custom Parts, tools, media and opt-in usage visibility (`showUsage`, default `false`).
 * When `showUsage` is enabled, completed assistant messages with usable accounting render a
 * {@link CostBadge} and an optional route model hint. Read part data inside JSX to observe
 * streamed updates.
 *
 * @example
 * ```tsx
 * import { ChatMessage } from "@pelen/kit/ui";
 * import type { UiMessage } from "@pelen/kit/chat";
 *
 * const message: UiMessage = {
 *   id: "m1",
 *   role: "assistant",
 *   parts: [{ type: "custom", id: "job", kind: "app.status", data: "Ready" }],
 *   status: "done",
 *   createdAt: Date.now(),
 * };
 *
 * const view = (
 *   <ChatMessage
 *     message={message}
 *     renderers={{ "app.status": part => <span>{String(part.data)}</span> }}
 *     onRetry={(id) => console.log("retry", id)}
 *   />
 * );
 * ```
 */
export function ChatMessage(props: ChatMessageProps): JSX.Element {
  return (
    <Show when={props.message.role === "user"} fallback={<AssistantMessage {...props} />}>
      <UserMessage {...props} />
    </Show>
  );
}
