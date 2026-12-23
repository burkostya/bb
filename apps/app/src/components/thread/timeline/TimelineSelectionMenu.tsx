import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
} from "react";
import { flushSync } from "react-dom";
import * as PopoverPrimitive from "@radix-ui/react-popover";
import { preventOverlayTriggerSelection } from "@bb/shared-ui/overlay-trigger";
import { usePortalScopeProps } from "@/lib/portal-scope";
import { Icon } from "@bb/shared-ui/icon";
import { PluginItemIcon } from "@/components/plugin/PluginIcon";
import { PluginSlotMount } from "@/components/plugin/PluginSlotMount";
import { useAppCommandHandler } from "@/components/commands/AppCommandProvider";
import { useVoiceInput } from "@/hooks/useVoiceInput";
import { transcribeVoiceInput } from "@/lib/api";
import {
  usePluginSlotKind,
  type PluginSelectionMenuSlot,
} from "@/lib/plugin-slots";
import type {
  ExperimentalSelectionMenuAction,
  ExperimentalSelectionMenuProps,
  ExperimentalSelectionMenuSurface,
  ExperimentalSelectionMenuVoice,
} from "@get-bb/plugin-sdk";
import {
  firstClientRect,
  messageProseSelectionClipboard,
  readSelectedMessageMarkdown,
  type MessageProseSelection,
} from "./SelectableMessageProse.js";
import type { ThreadTimelineMessageAction } from "./types.js";
import { SelectionQuestion } from "./SelectionQuestion.js";

const SELECTION_ACTION_BUTTON_CLASS =
  "inline-flex cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 text-xs text-foreground transition-colors hover:bg-surface-recessed focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring select-none disabled:pointer-events-none disabled:opacity-40 max-md:pointer-coarse:min-h-7 max-md:pointer-coarse:px-2 max-md:pointer-coarse:py-1";
const SELECTION_MENU_COLLISION_PADDING = 8;
const SELECTION_MENU_CONTENT_CLASS =
  "pointer-events-auto z-50 flex w-auto items-center gap-0.5 rounded-md border bg-popover p-0.5 text-popover-foreground shadow-md outline-none data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95";

export interface TimelineSelectionMenuProps {
  selection: MessageProseSelection | null;
  surface: ExperimentalSelectionMenuSurface;
  onAddToChat?: (text: string) => void;
  actions?: readonly ThreadTimelineMessageAction[];
  onSendQuestion?: (quote: string, question: string) => Promise<void>;
  onDraftQuestion?: (quote: string, question: string) => void;
  onReplyInSideChat?: (question: string) => Promise<void>;
  onQuestionFocus?: () => void;
  onDismiss: () => void;
  container?: HTMLElement | null;
}

interface SelectionAnchorElement {
  contextElement?: Element;
  getBoundingClientRect: () => DOMRect;
  hold: () => void;
  release: () => void;
}

const DETACHED_ANCHOR: SelectionAnchorElement = {
  getBoundingClientRect: () => new DOMRect(0, 0, 0, 0),
  hold: () => {},
  release: () => {},
};

function liveSelectionRange(): Range | null {
  const live = window.getSelection();
  if (live === null || live.rangeCount === 0 || live.isCollapsed) return null;
  return live.getRangeAt(0);
}

function findClippingAncestor(element: HTMLElement): HTMLElement | undefined {
  for (
    let ancestor = element.parentElement;
    ancestor !== null;
    ancestor = ancestor.parentElement
  ) {
    const style = getComputedStyle(ancestor);
    if (style.overflowX !== "visible" || style.overflowY !== "visible") {
      return ancestor;
    }
  }
  return undefined;
}

function clampWithin(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

function visibleBounds(boundary: HTMLElement | undefined): DOMRect {
  return (
    boundary?.getBoundingClientRect() ??
    new DOMRect(0, 0, window.innerWidth, window.innerHeight)
  );
}

function createSelectionAnchor(
  selection: MessageProseSelection,
  boundary: HTMLElement | undefined,
  retainedRange?: Range,
): SelectionAnchorElement {
  const side = selection.anchorSide ?? "top";
  const bounds = typeof window === "undefined" ? null : visibleBounds(boundary);
  const inset = SELECTION_MENU_COLLISION_PADDING;
  const pointLeft =
    selection.anchorPoint?.x ?? selection.rect.left + selection.rect.width / 2;
  const pointTop =
    selection.anchorPoint?.y ??
    (side === "bottom" ? selection.rect.bottom : selection.rect.top);
  const left =
    bounds === null
      ? pointLeft
      : clampWithin(pointLeft, bounds.left + inset, bounds.right - inset);
  const top =
    bounds === null
      ? pointTop
      : clampWithin(pointTop, bounds.top + inset, bounds.bottom - inset);
  const range =
    retainedRange ??
    selection.range ??
    (typeof window === "undefined" ? null : liveSelectionRange());
  const start = range?.startContainer ?? null;
  const contextElement =
    start instanceof Element ? start : (start?.parentElement ?? undefined);
  const liveRect = () => {
    const rect = range === null ? null : firstClientRect(range);
    return new DOMRect(
      left + (rect === null ? 0 : rect.left - selection.rect.left),
      top + (rect === null ? 0 : rect.top - selection.rect.top),
      0,
      0,
    );
  };
  let held: DOMRect | null = null;
  return {
    ...(contextElement === undefined ? {} : { contextElement }),
    getBoundingClientRect: () => held ?? liveRect(),
    hold: () => {
      held = liveRect();
    },
    release: () => {
      held = null;
    },
  };
}

interface SelectionMenuButton {
  key: string;
  icon: ReactNode;
  label: string;
  disabled: boolean;
  activate: () => void;
}

const SELECTION_ICON_CLASS = "size-3.5 text-muted-foreground";

function messageActionButton(
  action: ThreadTimelineMessageAction,
): SelectionMenuButton {
  return {
    key: action.key,
    icon: (
      <PluginItemIcon
        pluginId={action.pluginId}
        icon={action.icon}
        className={SELECTION_ICON_CLASS}
      />
    ),
    label: action.label,
    disabled: action.disabled,
    activate: () => {
      void action.run("selection");
    },
  };
}

function ActionButton({
  action,
  onDismiss,
}: {
  action: SelectionMenuButton;
  onDismiss: () => void;
}) {
  const ignoreNextClickRef = useRef(false);
  const activate = () => {
    flushSync(() => {
      action.activate();
      window.getSelection()?.removeAllRanges();
      onDismiss();
    });
  };
  const handlePointerDown = (event: PointerEvent<HTMLButtonElement>) => {
    if (event.pointerType === "mouse") return;
    event.preventDefault();
    ignoreNextClickRef.current = true;
  };
  const handlePointerUp = (event: PointerEvent<HTMLButtonElement>) => {
    if (event.pointerType === "mouse" || !ignoreNextClickRef.current) return;
    activate();
  };
  return (
    <button
      type="button"
      disabled={action.disabled}
      className={SELECTION_ACTION_BUTTON_CLASS}
      onMouseDown={(event: MouseEvent) => preventOverlayTriggerSelection(event)}
      onPointerDown={handlePointerDown}
      onPointerUp={handlePointerUp}
      onPointerCancel={() => {
        ignoreNextClickRef.current = false;
      }}
      onClick={() => {
        if (ignoreNextClickRef.current) {
          ignoreNextClickRef.current = false;
          return;
        }
        activate();
      }}
    >
      {action.icon}
      {action.label}
    </button>
  );
}

export function TimelineSelectionMenu({
  selection,
  surface,
  onAddToChat,
  actions = [],
  onSendQuestion,
  onDraftQuestion,
  onReplyInSideChat,
  onQuestionFocus,
  onDismiss,
  container,
}: TimelineSelectionMenuProps) {
  const portalScopeProps = usePortalScopeProps();
  const content = useRef<HTMLDivElement>(null);
  const canAskQuestion =
    onSendQuestion !== undefined && onDraftQuestion !== undefined;
  const questionSource = useMemo(() => {
    if (!canAskQuestion || selection === null) return null;
    return {
      quote:
        selection.markdown ?? readSelectedMessageMarkdown() ?? selection.text,
      range: selection.range ?? liveSelectionRange()?.cloneRange(),
    };
  }, [canAskQuestion, selection]);
  const focusQuestion = useCallback(() => {
    if (!canAskQuestion || !selection?.mouseSelection) return;
    const input = content.current?.querySelector("textarea");
    if (input && input !== document.activeElement) {
      input.focus({ preventScroll: true });
    }
  }, [canAskQuestion, selection]);
  useLayoutEffect(() => {
    focusQuestion();
  }, [focusQuestion]);
  const sideChatAction = actions.find(
    (action) =>
      action.pluginId === "side-chat" &&
      action.key.startsWith("side-chat/reply-in-side-chat/"),
  );
  const canReplyInSideChat =
    sideChatAction !== undefined && onReplyInSideChat !== undefined;
  const selectionMenuSlots = usePluginSlotKind("selectionMenus");
  const pluginMenu = useMemo(() => {
    let winner: PluginSelectionMenuSlot | null = null;
    for (const slot of selectionMenuSlots) {
      if (winner === null || slot.pluginId < winner.pluginId) winner = slot;
    }
    return winner;
  }, [selectionMenuSlots]);
  const transcriptListenersRef = useRef(
    new Set<(transcript: string, delivery: "insert" | "send") => void>(),
  );
  const voice = useVoiceInput({
    recordingKey: null,
    onTranscribe: async ({ file, signal }) =>
      (await transcribeVoiceInput(file, undefined, signal)).text,
    onTranscript: (text, delivery) => {
      for (const listener of transcriptListenersRef.current) {
        listener(text, delivery);
      }
    },
  });
  useAppCommandHandler(
    "composer.voice.toggle",
    () => {
      if (!voice.isProcessing && voice.isSupported) {
        if (voice.isRecording) voice.stop("insert");
        else void voice.start();
      }
      return true;
    },
    500,
    true,
    ({ target }) =>
      pluginMenu !== null &&
      canAskQuestion &&
      target instanceof Node &&
      content.current?.contains(target) === true,
  );

  useLayoutEffect(() => {
    const range = questionSource?.range;
    if (!range || typeof Highlight === "undefined" || !CSS.highlights) return;
    const highlight = new Highlight(range);
    CSS.highlights.set("bb-selection-question", highlight);
    return () => {
      if (CSS.highlights.get("bb-selection-question") === highlight) {
        CSS.highlights.delete("bb-selection-question");
      }
    };
  }, [questionSource]);

  useEffect(() => {
    if (selection === null || typeof window === "undefined") return;
    const dismissWhenSelectionLeaves = () => {
      const range = questionSource?.range ?? liveSelectionRange();
      const rect =
        range === null || range.collapsed ? null : firstClientRect(range);
      if (rect === null || rect.bottom < 0 || rect.top > window.innerHeight) {
        onDismiss();
      }
    };
    window.addEventListener("scroll", dismissWhenSelectionLeaves, true);
    window.addEventListener("resize", dismissWhenSelectionLeaves);
    return () => {
      window.removeEventListener("scroll", dismissWhenSelectionLeaves, true);
      window.removeEventListener("resize", dismissWhenSelectionLeaves);
    };
  }, [selection, questionSource, onDismiss]);

  const anchorSide =
    canAskQuestion && selection?.mouseSelection
      ? "top"
      : (selection?.anchorSide ?? "top");
  const collisionBoundary = useMemo(
    () => (container ? findClippingAncestor(container) : undefined),
    [container],
  );
  const virtualAnchor = useMemo(
    () =>
      selection === null
        ? DETACHED_ANCHOR
        : createSelectionAnchor(
            canAskQuestion && selection.mouseSelection
              ? { ...selection, anchorSide: "top", anchorPoint: undefined }
              : selection,
            collisionBoundary,
            questionSource?.range,
          ),
    [selection, collisionBoundary, canAskQuestion, questionSource],
  );
  const virtualAnchorRef = useMemo(
    () => ({ current: virtualAnchor }),
    [virtualAnchor],
  );

  if (!selection) return null;

  const quote =
    selection.markdown ?? readSelectedMessageMarkdown() ?? selection.text;
  const buttons: SelectionMenuButton[] = [
    ...(onAddToChat && !canAskQuestion
      ? [
          {
            key: "add-to-chat",
            icon: (
              <Icon
                name="MessageSquarePlus"
                className={SELECTION_ICON_CLASS}
                aria-hidden="true"
              />
            ),
            label: "Add to chat",
            disabled: false,
            activate: () =>
              onAddToChat(readSelectedMessageMarkdown() ?? selection.text),
          },
        ]
      : []),
    ...actions
      .filter(
        (action) =>
          !canAskQuestion || !canReplyInSideChat || action !== sideChatAction,
      )
      .map(messageActionButton),
  ];
  if (pluginMenu === null && !canAskQuestion && buttons.length === 0) {
    return null;
  }
  const finishQuestion = () => {
    window.getSelection()?.removeAllRanges();
    onDismiss();
  };
  const menuActions: ExperimentalSelectionMenuAction[] = actions.map(
    (action) => ({
      id: action.key,
      label: action.label,
      icon: (
        <PluginItemIcon
          pluginId={action.pluginId}
          icon={action.icon}
          className={SELECTION_ICON_CLASS}
        />
      ),
      disabled: action.disabled,
      run: () => action.run("selection"),
    }),
  );
  const menuCallbacks: ExperimentalSelectionMenuProps["callbacks"] = {
    ...(questionSource !== null && onSendQuestion !== undefined
      ? {
          send: async (question: string) => {
            await onSendQuestion(questionSource.quote, question);
            finishQuestion();
          },
        }
      : {}),
    ...(questionSource !== null && onDraftQuestion !== undefined
      ? {
          addToDraft: (question: string) => {
            onDraftQuestion(questionSource.quote, question);
            finishQuestion();
          },
        }
      : {}),
    ...(questionSource !== null && canReplyInSideChat
      ? {
          replyInSideChat: async (question: string) => {
            await onReplyInSideChat(question);
            finishQuestion();
          },
        }
      : {}),
    ...(onAddToChat !== undefined
      ? {
          addToChat: (text: string) => {
            onAddToChat(text);
            finishQuestion();
          },
        }
      : {}),
    dismiss: onDismiss,
  };
  const voiceBridge: ExperimentalSelectionMenuVoice | undefined =
    pluginMenu !== null && canAskQuestion
      ? {
          isSupported: voice.isSupported,
          isRecording: voice.isRecording,
          isProcessing: voice.isProcessing,
          isListening: voice.isListening,
          microphoneWarning: voice.microphoneWarning,
          start: () => {
            void voice.start();
          },
          stop: () => {
            voice.stop("insert");
          },
          cancel: () => {
            voice.cancel();
          },
          onTranscript: (listener) => {
            transcriptListenersRef.current.add(listener);
            return () => {
              transcriptListenersRef.current.delete(listener);
            };
          },
        }
      : undefined;
  const PluginMenuComponent = pluginMenu?.component ?? null;
  const builtInContents = (
    <>
      {questionSource !== null &&
      onSendQuestion !== undefined &&
      onDraftQuestion !== undefined ? (
        <SelectionQuestion
          onSend={(question) => onSendQuestion(questionSource.quote, question)}
          onAddToDraft={(question) =>
            onDraftQuestion(questionSource.quote, question)
          }
          onReplyInSideChat={canReplyInSideChat ? onReplyInSideChat : undefined}
          onFinish={finishQuestion}
        />
      ) : null}
      {buttons.map((action, index) => (
        <div key={action.key} className="flex items-center">
          {index > 0 ? (
            <span aria-hidden="true" className="mx-0.5 h-4 w-px bg-border" />
          ) : null}
          <ActionButton action={action} onDismiss={onDismiss} />
        </div>
      ))}
    </>
  );

  return (
    <PopoverPrimitive.Root
      open
      onOpenChange={(next) => {
        if (!next) onDismiss();
      }}
    >
      <PopoverPrimitive.Anchor virtualRef={virtualAnchorRef} />
      <PopoverPrimitive.Portal container={container ?? undefined}>
        <PopoverPrimitive.Content
          {...portalScopeProps}
          ref={content}
          role={canAskQuestion || pluginMenu !== null ? "region" : "group"}
          aria-label={
            pluginMenu !== null
              ? "Selection menu"
              : canAskQuestion
                ? "Selection question"
                : "Selection actions"
          }
          data-touch-selection-passthrough
          side={anchorSide}
          align="center"
          sideOffset={6}
          collisionPadding={SELECTION_MENU_COLLISION_PADDING}
          collisionBoundary={collisionBoundary}
          className={`${SELECTION_MENU_CONTENT_CLASS}${pluginMenu !== null ? " flex-col items-stretch" : canAskQuestion ? " flex-col items-stretch p-1" : ""}`}
          onFocusCapture={canAskQuestion ? onQuestionFocus : undefined}
          onCopy={(event) => {
            const { target } = event;
            const range = questionSource?.range;
            if (
              event.defaultPrevented ||
              !(target instanceof HTMLTextAreaElement) ||
              target.selectionStart !== target.selectionEnd ||
              !range ||
              range.collapsed ||
              liveSelectionRange() !== null
            )
              return;
            const payload = messageProseSelectionClipboard(range, "text");
            if (payload?.text) {
              event.clipboardData.setData("text/plain", payload.text);
              event.clipboardData.setData("text/html", payload.html);
              event.preventDefault();
            }
          }}
          onPointerEnter={() => virtualAnchor.hold()}
          onPointerLeave={() => virtualAnchor.release()}
          onEscapeKeyDown={() => onDismiss()}
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            focusQuestion();
          }}
          onCloseAutoFocus={(event) => event.preventDefault()}
        >
          {pluginMenu === null || PluginMenuComponent === null ? (
            builtInContents
          ) : (
            <PluginSlotMount
              key={`${pluginMenu.pluginId}/${pluginMenu.id}/${pluginMenu.generation}`}
              pluginId={pluginMenu.pluginId}
              slotKind="selectionMenu"
              slotId={pluginMenu.id}
              crashFallback={builtInContents}
            >
              <PluginMenuComponent
                selection={{
                  text: selection.text,
                  markdown: quote,
                  anchorSide,
                }}
                surface={surface}
                callbacks={menuCallbacks}
                voice={voiceBridge}
                actions={menuActions}
              />
            </PluginSlotMount>
          )}
        </PopoverPrimitive.Content>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  );
}
