import {
  children, createEffect, createMemo, createSignal, For, onCleanup, onMount, Show, untrack, type JSX,
} from "solid-js";
import type { UiMessage } from "../../chat/index.js";
import { cn } from "../cn.js";
import { IconArrowDown } from "../icons.js";
import { ChatMessage, type ChatMessageProps } from "./chat-message.js";
import { ChatRendererScope, type ChatRendererProps } from "./chat-renderers.js";

/** Props for {@link ChatThread}. */
export interface ChatThreadProps extends ChatRendererProps {
  /** Conversation messages in chronological order. */
  messages: UiMessage[];
  /** Session ID passed to part renderers and used to reset message rows when switching sessions. @default undefined */
  sessionId?: string;
  /**
   * Receives trimmed, nonblank follow-up `text` from a renderer, even while streaming.
   * @default undefined — use the enclosing send handler, if any.
   */
  onSend?: (text: string) => void | Promise<void>;
  /** Marks the log `aria-busy` while a reply streams so screen readers are not flooded per token. */
  streaming?: boolean;
  /** Forwarded to each {@link ChatMessage}. */
  onRetry?: (id: string) => void;
  /** Forwarded to each {@link ChatMessage}. */
  renderContent?: ChatMessageProps["renderContent"];
  /** Forwarded to each {@link ChatMessage} to show raw tool call pills inline. @default false */
  showToolDetails?: boolean;
  /** Live activity label forwarded to the currently streaming assistant {@link ChatMessage}. */
  activityLabel?: string;
  /** Rendered when there are no messages. */
  emptyState?: JSX.Element;
  /** Additional classes merged onto the root element. */
  class?: string;
}

/** Distance from the bottom (px) within which the thread keeps following new content. */
const STICK_THRESHOLD = 32;

interface MessageRecord {
  readonly message: () => UiMessage;
  readonly setMessage: (message: UiMessage) => void;
}

/** Tracks everything in any message that can change the thread's height. */
function trackMessages(messages: UiMessage[]): void {
  for (const message of messages) {
    void message.status;
    void message.error;
    void message.usage;
    for (const part of message.parts) {
      if (part.type === "tool") {
        void part.status;
        void part.summary;
        void part.activityLabel;
      } else if (part.type === "media") {
        void part.url;
      } else if (part.type === "custom") {
        void part.data;
      } else {
        void part.text.length;
      }
    }
  }
}

/**
 * Renders a scrollable, polite live log of chat messages that sticks to the bottom
 * while the user is there and offers a "Jump to latest" pill otherwise.
 *
 * Messages inherit the thread's {@link ChatRendererProps}, including opt-in `showUsage`
 * (default `false`). Within one session, a stable message ID preserves the row across
 * updates. Renderer state also depends on the segment and renderer function keeping their
 * identities. Changing the session ID resets the rows.
 *
 * @example
 * ```tsx
 * import { ChatThread, createPelenChat } from "@pelen/kit/ui";
 * import type { ChatTransport } from "@pelen/kit/chat";
 *
 * declare const transport: ChatTransport;
 *
 * function Conversation() {
 *   const chat = createPelenChat({ transport });
 *   return (
 *     <ChatThread
 *       messages={chat.messages()}
 *       sessionId={chat.sessionId() ?? undefined}
 *       renderers={{ "app.status": part => <span>{String(part.data)}</span> }}
 *       streaming={chat.status() === "streaming"}
 *       onRetry={(id) => void chat.retry(id)}
 *       emptyState={<p>Ask anything.</p>}
 *     />
 *   );
 * }
 * ```
 */
export function ChatThread(props: ChatThreadProps): JSX.Element {
  const [stick, setStick] = createSignal(true);
  const emptyState = children(() => props.emptyState);
  let logEl: HTMLDivElement | undefined;
  let contentEl: HTMLDivElement | undefined;

  let records = new Map<string, MessageRecord>();
  let previousSessionId: string | undefined;
  const orderedRecords = createMemo(() => {
    const sessionId = props.sessionId;
    if (sessionId !== previousSessionId) {
      records.clear();
      previousSessionId = sessionId;
    }
    const next = new Map<string, MessageRecord>();
    // Keep each row's Solid owner when the reducer replaces its message.
    const ordered = props.messages.map((message): MessageRecord => {
      const key = `${sessionId ?? ""}:${message.id}`;
      let record = records.get(key);
      if (record === undefined) {
        const [getMessage, setMessage] = createSignal(message);
        record = { message: getMessage, setMessage };
      } else {
        record.setMessage(message);
      }
      next.set(key, record);
      return record;
    });
    records = next;
    return ordered;
  });

  const sendFromRenderer = async (text: string): Promise<boolean> => {
    const send = props.onSend;
    if (send === undefined) return false;
    await send(text);
    return true;
  };

  const scrollToBottom = (): void => {
    if (logEl) {
      logEl.scrollTop = logEl.scrollHeight;
    }
  };

  const onScroll = (): void => {
    const el = logEl;
    if (!el) {
      return;
    }
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    setStick(distance <= STICK_THRESHOLD);
  };

  createEffect(() => {
    void props.messages.length;
    trackMessages(props.messages);
    if (untrack(stick)) {
      scrollToBottom();
    }
  });

  // Layout growth that no message field reflects (expanded tool details,
  // images, fonts) still keeps the thread pinned while the user is at the bottom.
  onMount(() => {
    if (typeof ResizeObserver !== "function" || !contentEl) {
      return;
    }
    const observer = new ResizeObserver(() => {
      if (untrack(stick)) {
        scrollToBottom();
      }
    });
    observer.observe(contentEl);
    onCleanup(() => observer.disconnect());
  });

  return (
    <div class={cn("relative flex min-h-0 flex-1 flex-col", props.class)}>
      <div
        ref={(el) => (logEl = el)}
        role="log"
        aria-live="polite"
        aria-relevant="additions"
        aria-busy={props.streaming ? "true" : undefined}
        onScroll={onScroll}
        class="flex-1 overflow-y-auto"
      >
        <div ref={(el) => (contentEl = el)}>
          <Show
            when={props.messages.length > 0 || emptyState() == null}
            fallback={emptyState()}
          >
            <ChatRendererScope options={props} send={props.onSend === undefined ? undefined : sendFromRenderer}>
              <div class="flex flex-col gap-4 p-4">
                <For each={orderedRecords()}>
                  {({ message }) => (
                    <ChatMessage
                      message={message()}
                      sessionId={props.sessionId}
                      {...(props.onRetry ? { onRetry: props.onRetry } : {})}
                      {...(props.renderContent ? { renderContent: props.renderContent } : {})}
                      {...(props.showToolDetails !== undefined ? { showToolDetails: props.showToolDetails } : {})}
                      {...(message().role === "assistant" && message().status === "streaming" && props.activityLabel !== undefined
                        ? { activityLabel: props.activityLabel }
                        : {})}
                    />
                  )}
                </For>
              </div>
            </ChatRendererScope>
          </Show>
        </div>
      </div>
      <Show when={!stick() && props.messages.length > 0}>
        <button
          type="button"
          onClick={() => {
            scrollToBottom();
            setStick(true);
          }}
          class="absolute bottom-3 left-1/2 inline-flex -translate-x-1/2 cursor-pointer items-center gap-1.5 rounded-full bg-secondary px-3 py-1 text-xs text-secondary-foreground shadow transition-colors hover:bg-secondary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <IconArrowDown size={14} />
          <span>Jump to latest</span>
        </button>
      </Show>
    </div>
  );
}
