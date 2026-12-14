import { createEffect, createMemo, createSignal, on, onCleanup, Show, type JSX } from "solid-js";
import { cn } from "../cn.js";
import { IconGrip, IconMaximize, IconPlus, IconX } from "../icons.js";
import { IconButton } from "../primitives/icon-button.js";
import type { ShellLink } from "../shell/sidebar-nav.js";
import { ChatRendererScope, type ChatRendererProps } from "./chat-renderers.js";

/** Props for {@link ChatSidebar}. */
export interface ChatSidebarProps extends ChatRendererProps {
  /** Whether the sidebar is shown; renders nothing while `false`. */
  open: boolean;
  /** Called by the close button and an unhandled Escape key. */
  onClose: () => void;
  /** Header text and accessible name of the landmark. @default "Assistant" */
  title?: string;
  /** Shows an "Open full page" link to this href in the header. */
  expandHref?: string;
  /** Custom router link component for `expandHref`. Defaults to a native `<a>`. */
  link?: ShellLink;
  /** Shows a "New chat" button in the header. */
  onNewChat?: () => void;
  /** Minimum width in pixels. @default 340 */
  minWidth?: number;
  /** Maximum width in pixels, capped at 75% of the viewport subject to `minWidth`. @default 760 */
  maxWidth?: number;
  /** Initial width in pixels when nothing is stored, and the double-click reset target. @default 420 */
  defaultWidth?: number;
  /** `localStorage` key persisting the chosen width. @default "pelen-chat-width" */
  storageKey?: string;
  /** Additional classes merged onto the `<aside>`. */
  class?: string;
  /** Sidebar content, typically a `ChatPanel variant="drawer"`. */
  children: JSX.Element;
}

const DEFAULT_MIN_WIDTH = 340;
const DEFAULT_MAX_WIDTH = 760;
const DEFAULT_WIDTH = 420;
const DEFAULT_STORAGE_KEY = "pelen-chat-width";
const DEFAULT_VIEWPORT_WIDTH = 1280;
const KEY_STEP = 16;
const KEY_STEP_LARGE = 64;

/** Normalizes `min`, `max`, and `viewportWidth` to the effective `[min, max]` width bounds. */
function resolveChatBounds(
  min: number,
  max: number,
  viewportWidth: number,
): { min: number; max: number } {
  const safeMin = Number.isFinite(min) ? min : DEFAULT_MIN_WIDTH;
  const safeMax = Number.isFinite(max) ? max : DEFAULT_MAX_WIDTH;
  const safeViewport = Number.isFinite(viewportWidth) ? viewportWidth : DEFAULT_VIEWPORT_WIDTH;
  return {
    min: safeMin,
    max: Math.max(safeMin, Math.min(safeMax, Math.floor(0.75 * safeViewport))),
  };
}

/**
 * Clamps a sidebar width (rounded to whole pixels) between `min` and
 * `max(min, min(max, floor(0.75 * viewportWidth)))`. `NaN` clamps to `min`,
 * while `±Infinity` clamp to the upper/lower bounds.
 *
 * @param width - Requested width in pixels.
 * @param min - Minimum width in pixels; non-finite values fall back to `340`.
 * @param max - Maximum width in pixels; non-finite values fall back to `760`.
 * @param viewportWidth - Current viewport width in pixels; non-finite values fall back to `1280`.
 * @returns The clamped, rounded width in pixels.
 * @example
 * ```ts
 * import { clampChatWidth } from "@pelen/kit/ui";
 *
 * clampChatWidth(900, 340, 760, 1280); // 760
 * clampChatWidth(900, 340, 760, 800); // 600 (75% of the viewport)
 * clampChatWidth(200, 340, 760, 1280); // 340
 * ```
 */
export function clampChatWidth(
  width: number,
  min: number,
  max: number,
  viewportWidth: number,
): number {
  const bounds = resolveChatBounds(min, max, viewportWidth);
  if (Number.isNaN(width)) {
    return bounds.min;
  }
  return Math.min(Math.max(Math.round(width), bounds.min), bounds.max);
}

function storage(): Storage | undefined {
  try {
    return typeof localStorage === "undefined" ? undefined : localStorage;
  } catch {
    return undefined;
  }
}

function safeReadNumber(key: string): number | null {
  try {
    const raw = storage()?.getItem(key);
    if (raw == null || raw.trim() === "") {
      return null;
    }
    const value = Number(raw);
    return Number.isFinite(value) ? value : null;
  } catch {
    return null;
  }
}

function safeWriteNumber(key: string, value: number): void {
  try {
    storage()?.setItem(key, String(value));
  } catch {
    // Storage may be full, disabled or blocked; the width simply is not persisted.
  }
}

function viewportWidthNow(): number {
  return typeof window === "undefined" ? DEFAULT_VIEWPORT_WIDTH : window.innerWidth;
}

const DefaultLink: ShellLink = (props) => <a {...props} />;

/**
 * Renders the Chat Sidebar as a right-docked, horizontally resizable `<aside>`.
 *
 * Descendant chat surfaces inherit its {@link ChatRendererProps}, including the
 * action handler and opt-in `showUsage` (default `false`), without duplicating the
 * compact session usage summary rendered by a nested {@link ChatPanel}. The left-edge
 * separator resizes by pointer drag or arrow keys (Shift for larger steps, Home/End
 * for the bounds, double-click to reset) and the sidebar saves the chosen width when
 * `localStorage` is writable.
 *
 * @remarks Browser-oriented: reads `window.innerWidth` and `localStorage` when available and
 * falls back to a 1280px viewport and an unpersisted width when they are missing or blocked.
 * @example
 * ```tsx
 * import { ChatLauncher, ChatPanel, ChatSidebar, createPelenChat } from "@pelen/kit/ui";
 * import type { ChatTransport } from "@pelen/kit/chat";
 * import { createSignal } from "solid-js";
 *
 * declare const transport: ChatTransport;
 *
 * export function Assistant() {
 *   const [open, setOpen] = createSignal(false);
 *   const chat = createPelenChat({ transport });
 *   return (
 *     <>
 *       <ChatLauncher open={open()} onOpen={() => setOpen(true)} />
 *       <ChatSidebar open={open()} onClose={() => setOpen(false)} onNewChat={() => chat.reset()}
 *         renderers={{ "app.status": part => <span>{String(part.data)}</span> }}>
 *         <ChatPanel chat={chat} variant="drawer" />
 *       </ChatSidebar>
 *     </>
 *   );
 * }
 * ```
 */
export function ChatSidebar(props: ChatSidebarProps): JSX.Element {
  const rawMinWidth = (): number => props.minWidth ?? DEFAULT_MIN_WIDTH;
  const rawMaxWidth = (): number => props.maxWidth ?? DEFAULT_MAX_WIDTH;
  const defaultWidth = (): number => props.defaultWidth ?? DEFAULT_WIDTH;
  const storageKey = (): string => props.storageKey ?? DEFAULT_STORAGE_KEY;

  const [viewportWidth, setViewportWidth] = createSignal(viewportWidthNow());
  const [width, setWidth] = createSignal(safeReadNumber(storageKey()) ?? defaultWidth());
  const bounds = createMemo(() => resolveChatBounds(rawMinWidth(), rawMaxWidth(), viewportWidth()));
  const normalizedMin = (): number => bounds().min;
  const maxAllowed = (): number => bounds().max;
  // Re-clamps whenever the viewport or the bounds change, keeping the stored preference intact.
  const clampedWidth = createMemo(() =>
    clampChatWidth(width(), rawMinWidth(), rawMaxWidth(), viewportWidth()),
  );

  const clamp = (value: number): number =>
    clampChatWidth(value, rawMinWidth(), rawMaxWidth(), viewportWidth());

  const commit = (value: number): void => {
    const next = clamp(value);
    setWidth(next);
    safeWriteNumber(storageKey(), next);
  };

  let disposed = false;
  let asideEl: HTMLElement | undefined;
  let stopDrag: (() => void) | undefined;

  createEffect(
    on(
      storageKey,
      (key) => {
        stopDrag?.();
        setWidth(safeReadNumber(key) ?? defaultWidth());
      },
      { defer: true },
    ),
  );

  if (typeof window !== "undefined") {
    const onResize = (): void => {
      setViewportWidth(window.innerWidth);
    };
    window.addEventListener("resize", onResize);
    onCleanup(() => window.removeEventListener("resize", onResize));
  }

  onCleanup(() => {
    disposed = true;
    stopDrag?.();
  });

  createEffect(() => {
    if (!props.open) {
      stopDrag?.();
      return;
    }
    queueMicrotask(() => {
      if (props.open && !disposed && asideEl && !asideEl.contains(asideEl.ownerDocument.activeElement)) {
        asideEl.focus();
      }
    });
    if (typeof document === "undefined") {
      return;
    }
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === "Escape" && !e.defaultPrevented) {
        props.onClose();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    onCleanup(() => document.removeEventListener("keydown", onKeyDown));
  });

  const onPointerDown = (e: PointerEvent): void => {
    if (e.button !== 0 || stopDrag !== undefined || typeof window === "undefined") {
      return;
    }
    e.preventDefault();
    const handle = e.currentTarget as HTMLElement;
    const activePointerId = e.pointerId;
    const startX = e.clientX;
    const startWidth = clampedWidth();
    try {
      handle.setPointerCapture?.(activePointerId);
    } catch {
      // Capture is best-effort; window listeners still track the drag.
    }

    const onMove = (ev: PointerEvent): void => {
      if (ev.pointerId !== activePointerId) {
        return;
      }
      if (Number.isFinite(ev.clientX)) {
        setWidth(clamp(startWidth + (startX - ev.clientX)));
      }
    };
    const endDrag = (): void => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      handle.removeEventListener("lostpointercapture", onLostCapture);
      try {
        if (handle.hasPointerCapture?.(activePointerId)) {
          handle.releasePointerCapture(activePointerId);
        }
      } catch {
        // Ignore: the pointer may already be released.
      }
      stopDrag = undefined;
    };
    const onUp = (ev: PointerEvent): void => {
      if (ev.pointerId !== activePointerId) {
        return;
      }
      endDrag();
      safeWriteNumber(storageKey(), clampedWidth());
    };
    const onCancel = (ev: PointerEvent): void => {
      if (ev.pointerId !== activePointerId) {
        return;
      }
      endDrag();
    };
    const onLostCapture = (ev: PointerEvent): void => {
      if (ev.pointerId !== activePointerId) {
        return;
      }
      endDrag();
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
    handle.addEventListener("lostpointercapture", onLostCapture);
    stopDrag = endDrag;
  };

  const onSeparatorKeyDown = (e: KeyboardEvent): void => {
    const step = e.shiftKey ? KEY_STEP_LARGE : KEY_STEP;
    switch (e.key) {
      case "ArrowLeft":
        commit(clampedWidth() + step);
        break;
      case "ArrowRight":
        commit(clampedWidth() - step);
        break;
      case "Home":
        commit(normalizedMin());
        break;
      case "End":
        commit(maxAllowed());
        break;
      default:
        return;
    }
    e.preventDefault();
  };

  const title = (): string => props.title ?? "Assistant";

  const expandLink = (): JSX.Element => {
    const href = props.expandHref;
    if (href === undefined) {
      return undefined;
    }
    const Link = props.link ?? DefaultLink;
    return (
      <Link
        href={href}
        class="inline-flex size-8 items-center justify-center rounded-md text-foreground transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <IconMaximize />
        <span class="sr-only">Open full page</span>
      </Link>
    );
  };

  return (
    <Show when={props.open}>
      <aside
        ref={(el) => (asideEl = el)}
        role="complementary"
        aria-label={title()}
        tabindex={-1}
        class={cn(
          "fixed top-0 right-0 z-40 flex h-dvh w-full flex-col border-l border-border bg-background shadow-xl outline-none animate-[pelen-slide-in-right_200ms_var(--ease-out-expo)] md:w-[var(--pelen-chat-width)]",
          props.class,
        )}
        style={{ "--pelen-chat-width": `${clampedWidth()}px` }}
      >
        <div
          role="separator"
          aria-label="Resize assistant"
          aria-orientation="vertical"
          aria-valuemin={normalizedMin()}
          aria-valuemax={maxAllowed()}
          aria-valuenow={clampedWidth()}
          tabindex={0}
          onPointerDown={onPointerDown}
          onKeyDown={onSeparatorKeyDown}
          onDblClick={() => commit(defaultWidth())}
          class="group absolute inset-y-0 left-0 hidden w-2 -translate-x-1/2 cursor-col-resize touch-none select-none items-center justify-center hover:bg-primary/20 focus-visible:bg-primary/30 focus-visible:outline-none md:flex"
        >
          <IconGrip
            size={14}
            class="text-muted-foreground/60 transition-colors group-hover:text-foreground group-focus-visible:text-foreground"
          />
        </div>
        <div class="flex h-12 shrink-0 items-center gap-1 border-b border-border px-3">
          <h2 class="truncate text-sm font-semibold text-foreground">{title()}</h2>
          <div class="ml-auto flex items-center gap-1">
            <Show when={props.onNewChat}>
              <IconButton label="New chat" variant="ghost" onClick={() => props.onNewChat?.()}>
                <IconPlus />
              </IconButton>
            </Show>
            {expandLink()}
            <IconButton label="Close assistant" variant="ghost" onClick={() => props.onClose()}>
              <IconX />
            </IconButton>
          </div>
        </div>
        <div class="flex min-h-0 flex-1 flex-col">
          <ChatRendererScope options={props}>{props.children}</ChatRendererScope>
        </div>
      </aside>
    </Show>
  );
}
