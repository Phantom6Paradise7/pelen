import { children, createMemo, For, Show, type JSX } from "solid-js";
import { safeMediaUrl, type ChatAttachmentRef } from "../../chat/index.js";
import { CostBadge } from "../ai/cost-badge.js";
import { cn } from "../cn.js";
import { ChatComposer, type ChatComposerProps } from "./chat-composer.js";
import type { ChatMessageProps } from "./chat-message.js";
import {
  ChatRendererScope,
  resolveChatUsageDisplay,
  useShowUsage,
  type ChatRendererProps,
} from "./chat-renderers.js";
import { ChatThread } from "./chat-thread.js";
import type { PelenChat } from "./create-pelen-chat.js";

/** Props for {@link ChatPanel}. */
export interface ChatPanelProps extends ChatRendererProps {
  /** Chat state and actions, typically from `createPelenChat`. */
  chat: PelenChat;
  /**
   * Layout: `"panel"` is a bordered card, `"page"` a centered full-height column,
   * `"drawer"` fills its container (for example a `ChatSidebar`). @default "panel"
   */
  variant?: "panel" | "page" | "drawer";
  /** Title rendered in a simple header bar (ignored when `header` is given). */
  title?: JSX.Element;
  /** Custom header replacing the title bar. */
  header?: JSX.Element;
  /** Slot rendered directly above the thread (for example a quota or offline notice). */
  notice?: JSX.Element;
  /** Content shown while the conversation has no messages. */
  emptyState?: JSX.Element;
  /** Prompt chips shown while the conversation is empty; clicking one sends it. */
  suggestions?: string[];
  /** Props forwarded to the {@link ChatComposer}. */
  composer?: Omit<ChatComposerProps, "onSend" | "onStop" | "streaming">;
  /**
   * Optional submit handler invoked instead of `chat.send` for the composer, suggestions, and part renderers.
   * Composer and suggestion submissions pass the message `text` and `attachments` (ready
   * attachment references or `undefined`). Renderers pass only the trimmed follow-up `text`.
   * @default undefined — use `chat.send`.
   */
  onSend?: (text: string, attachments?: ChatAttachmentRef[]) => void | Promise<void>;
  /** Custom message content renderer forwarded to each message. */
  renderContent?: ChatMessageProps["renderContent"];
  /** Forwarded to {@link ChatThread} to show raw tool call cards inline. @default false */
  showToolDetails?: boolean;
  /** Additional classes merged onto the root element. */
  class?: string;
}

const VARIANT_CLASSES: Record<NonNullable<ChatPanelProps["variant"]>, string> = {
  panel: "flex min-h-0 flex-col overflow-hidden rounded-xl border border-border bg-card",
  page: "mx-auto flex h-full min-h-0 w-full max-w-3xl flex-col",
  drawer: "flex h-full min-h-0 flex-col",
};

/**
 * Connects a {@link PelenChat} to a {@link ChatThread} and a
 * {@link ChatComposer}, with optional header, notice slot, empty state and suggestions.
 *
 * The thread inherits the panel's {@link ChatRendererProps} (including opt-in `showUsage`,
 * default `false`) and session ID. When `showUsage` resolves to `true` and `chat.sessionUsage`
 * carries usable accounting, the panel renders one compact Chat Session usage summary above
 * the composer. Renderer follow-ups skip composer attachments and return `false` while streaming.
 *
 * @example
 * ```tsx
 * import { ChatPanel, createPelenChat } from "@pelen/kit/ui";
 * import { sseTransport } from "@pelen/kit/chat";
 *
 * export function Assistant() {
 *   const chat = createPelenChat({ transport: sseTransport({ url: "https://example.com/api/chat" }) });
 *   return (
 *     <ChatPanel
 *       chat={chat}
 *       title="Assistant"
 *       renderers={{ "app.status": part => <span>{String(part.data)}</span> }}
 *       suggestions={["What can you do?"]}
 *       composer={{ placeholder: "Ask the assistant…" }}
 *     />
 *   );
 * }
 * ```
 * @example
 * Opt-in usage and estimated cost visibility
 * ```tsx
 * import { ChatPanel, createPelenChat } from "@pelen/kit/ui";
 * import type { ChatTransport } from "@pelen/kit/chat";
 *
 * declare const transport: ChatTransport;
 *
 * export function CostAwareAssistant() {
 *   const chat = createPelenChat({ transport });
 *   return <ChatPanel chat={chat} showUsage />;
 * }
 * ```
 */
export function ChatPanel(props: ChatPanelProps): JSX.Element {
  // Read `chat` once per change: an inline `chat={createPelenChat(...)}` compiles to a
  // getter that would otherwise build a fresh chat on every access.
  const chat = createMemo(() => props.chat);
  const showUsage = useShowUsage(props);
  const streaming = (): boolean => chat().status() === "streaming";
  const sessionUsageDisplay = createMemo(() =>
    showUsage() ? resolveChatUsageDisplay(chat().sessionUsage?.()) : undefined,
  );
  const hasSuggestions = (): boolean => (props.suggestions?.length ?? 0) > 0;
  const statusLabel = (): string | undefined =>
    streaming() ? chat().statusLabel() || undefined : undefined;
  const activityLabel = (): string | undefined => {
    if (!streaming()) {
      return undefined;
    }
    const current = chat();
    const label = current.activityLabel ? current.activityLabel() : current.statusLabel();
    return label || undefined;
  };
  const hasStreamingAssistant = (): boolean =>
    chat().messages().some((m) => m.role === "assistant" && m.status === "streaming");

  const header = children(() => props.header);
  const title = children(() => (header() != null ? undefined : props.title));
  const notice = children(() => props.notice);
  const emptyState = children(() => props.emptyState);

  const emptyContent = (): JSX.Element | undefined => {
    const content = emptyState();
    if (content == null && !hasSuggestions()) {
      return undefined;
    }
    return (
      <div class="flex flex-col items-center justify-center gap-4 p-6 text-center">
        {content}
        <Show when={hasSuggestions()}>
          <ul aria-label="Suggestions" class="flex flex-wrap justify-center gap-2">
            <For each={props.suggestions}>
              {(suggestion) => (
                <li>
                  <button
                    type="button"
                    onClick={() => handleSend(suggestion)}
                    class="rounded-full border border-border bg-background px-3 py-1.5 text-sm text-foreground transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    {suggestion}
                  </button>
                </li>
              )}
            </For>
          </ul>
        </Show>
      </div>
    );
  };

  const readyAttachmentRefs = (): ChatAttachmentRef[] =>
    (props.composer?.attachments ?? [])
      .filter((attachment) => attachment.status === "ready")
      .map((attachment) => {
        const rawUrl = attachment.url ?? attachment.previewUrl ?? "";
        const safeUrl =
          rawUrl.length > 0
            ? safeMediaUrl(rawUrl, {
                allowBlob: true,
                allowDataImage: attachment.mimeType.startsWith("image/"),
              }) ?? undefined
            : undefined;
        return {
          id: attachment.id,
          name: attachment.name,
          mimeType: attachment.mimeType,
          size: attachment.size,
          ...(safeUrl !== undefined ? { url: safeUrl } : {}),
        };
      });

  const handleSend = (text: string): void => {
    const refs = readyAttachmentRefs();
    const attachments = refs.length > 0 ? refs : undefined;
    if (props.onSend) {
      void props.onSend(text, attachments);
      return;
    }
    if (attachments === undefined) {
      void chat().send(text);
    } else {
      void chat().send(text, attachments);
    }
  };

  const sendFromRenderer = async (text: string): Promise<boolean> => {
    const content = text.trim();
    if (content.length === 0 || streaming()) return false;
    const send = props.onSend;
    if (send === undefined) await chat().send(content);
    else await send(content);
    return true;
  };
  return (
    <ChatRendererScope options={props} send={sendFromRenderer}>
      <div class={cn(VARIANT_CLASSES[props.variant ?? "panel"], props.class)}>
        <Show
          when={header() != null}
          fallback={
            <Show when={title() != null}>
              <div class="flex h-12 shrink-0 items-center border-b border-border px-4 text-sm font-semibold text-foreground">
                {title()}
              </div>
            </Show>
          }
        >
          {header()}
        </Show>
        {notice()}
        <ChatThread
          messages={chat().messages()}
          streaming={streaming()}
          onRetry={(id) => void chat().retry(id)}
          sessionId={chat().sessionId() ?? undefined}
          {...(props.renderContent ? { renderContent: props.renderContent } : {})}
          {...(props.showToolDetails !== undefined ? { showToolDetails: props.showToolDetails } : {})}
          {...(activityLabel() !== undefined ? { activityLabel: activityLabel() } : {})}
          emptyState={emptyContent()}
        />
        <Show when={!hasStreamingAssistant() ? statusLabel() : undefined}>
          {(label) => (
            <p role="status" class="shrink-0 px-4 pb-1 text-xs text-muted-foreground">
              {label()}
            </p>
          )}
        </Show>
        <Show when={sessionUsageDisplay()}>
          {(usage) => (
            <div
              data-chat-session-usage
              class="flex shrink-0 items-center justify-between gap-2 border-t border-border/60 px-4 py-1.5 text-xs text-muted-foreground"
            >
              <span>Session</span>
              <CostBadge
                {...(usage().costUsd !== undefined ? { costUsd: usage().costUsd } : {})}
                {...(usage().tokens !== undefined ? { tokens: usage().tokens } : {})}
                {...(usage().costIncomplete ? { costIncomplete: true } : {})}
              />
            </div>
          )}
        </Show>
        <div class="shrink-0 p-3">
          <ChatComposer
            {...(props.composer ?? {})}
            streaming={streaming()}
            onSend={handleSend}
            onStop={() => chat().stop()}
          />
        </div>
      </div>
    </ChatRendererScope>
  );
}
