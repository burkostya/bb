// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { defaultAppSettings } from "@bb/domain";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AppCommandProvider,
  useAppCommandContext,
  useAppCommandHandler,
} from "@/components/commands/AppCommandProvider";
import { useVoiceInput } from "@/hooks/useVoiceInput";
import { TimelineSelectionMenu } from "./TimelineSelectionMenu";

vi.mock("@/hooks/useVoiceInput", () => ({ useVoiceInput: vi.fn() }));
vi.mock("@/lib/bb-desktop", () => ({ getBbDesktopInfo: () => null }));
vi.mock("@/hooks/queries/system-queries", () => ({
  useSystemConfig: () => ({
    data: {
      generalSettings: defaultAppSettings,
      keybindings: [
        {
          command: "composer.voice.toggle",
          desktopOnly: false,
          shortcut: {
            key: "F4",
            mod: false,
            meta: false,
            control: false,
            alt: false,
            shift: false,
          },
          when: {
            all: ["mainSurface", "promptAvailable"],
            none: ["modalOpen", "terminalFocus", "browserFocus"],
          },
        },
      ],
    },
  }),
}));

const mainVoice = vi.fn(() => true);

function MainComposer() {
  useAppCommandContext("promptAvailable", true);
  useAppCommandHandler("composer.voice.toggle", mainVoice);
  return <button type="button">Main composer</button>;
}

function setup({ mouseSelection = true, send = vi.fn(async () => {}) } = {}) {
  const voice = {
    isSupported: true,
    isListening: false,
    isRecording: false,
    isProcessing: false,
    failedRecordings: [],
    microphoneWarning: null,
    start: vi.fn(),
    stop: vi.fn(),
  };
  vi.mocked(useVoiceInput).mockReturnValue(
    voice as unknown as ReturnType<typeof useVoiceInput>,
  );
  const draft = vi.fn();
  const side = vi.fn(async () => {});
  const dismiss = vi.fn();
  const props = {
    selection: {
      text: "Selected quote",
      rect: new DOMRect(10, 10, 80, 16),
      mouseSelection,
    },
    onSendQuestion: send,
    onDraftQuestion: draft,
    onReplyInSideChat: side,
    onDismiss: dismiss,
    actions: [
      {
        key: "side-chat/reply-in-side-chat/1",
        pluginId: "side-chat",
        icon: "SideChat",
        label: "Reply in side chat",
        placement: "selection" as const,
        disabled: false,
        run: vi.fn(),
      },
    ],
  };
  const element = () => (
    <AppCommandProvider>
      <MainComposer />
      <TimelineSelectionMenu surface="thread" {...props} />
    </AppCommandProvider>
  );
  const view = render(element());
  const textarea = screen.getByRole("textbox", { name: "Ask about selection" });
  return {
    send,
    draft,
    side,
    dismiss,
    textarea,
    voice,
    rerender: () => view.rerender(element()),
  };
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("timeline selection question", () => {
  it.each([
    ["send", {}, ["Selected quote", "Why?"]],
    ["draft", { ctrlKey: true }, ["Selected quote", "Why?"]],
    ["side", { altKey: true }, ["Why?"]],
  ] as const)(
    "routes Enter to %s from the auto-focused question",
    async (action, modifiers, expected) => {
      const popup = setup();
      expect(document.activeElement).toBe(popup.textarea);
      fireEvent.change(popup.textarea, { target: { value: " Why? " } });
      fireEvent.keyDown(popup.textarea, { key: "Enter", ...modifiers });
      await waitFor(() => expect(popup.dismiss).toHaveBeenCalledOnce());
      for (const key of ["send", "draft", "side"] as const) {
        if (key === action)
          expect(popup[key]).toHaveBeenCalledWith(...expected);
        else expect(popup[key]).not.toHaveBeenCalled();
      }
    },
  );

  it("does not steal focus while extending a keyboard selection, and does not submit during IME composition or Shift+Enter", () => {
    const { textarea, send, draft, side } = setup({ mouseSelection: false });
    expect(document.activeElement).not.toBe(textarea);
    fireEvent.change(textarea, { target: { value: "Why?" } });
    expect(fireEvent.keyDown(textarea, { key: "Enter", shiftKey: true })).toBe(
      true,
    );
    fireEvent.keyDown(textarea, { key: "Enter", isComposing: true });
    expect(send).not.toHaveBeenCalled();
    expect(draft).not.toHaveBeenCalled();
    expect(side).not.toHaveBeenCalled();
  });

  it("keeps the question editable if sending fails", async () => {
    const { textarea, dismiss } = setup({
      send: vi.fn(async () => {
        throw new Error("Service unavailable");
      }),
    });
    fireEvent.change(textarea, { target: { value: "Keep me" } });
    fireEvent.keyDown(textarea, { key: "Enter" });
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Service unavailable",
    );
    expect(textarea).toBeInstanceOf(HTMLTextAreaElement);
    expect((textarea as HTMLTextAreaElement).value).toBe("Keep me");
    expect(textarea.hasAttribute("readonly")).toBe(false);
    expect(dismiss).not.toHaveBeenCalled();
  });

  it("leaves the microphone mute key and indicator alone and uses F4 to dictate without sending", () => {
    const { textarea, voice, rerender, send } = setup();
    const indicator = screen.getByRole("status");
    expect(indicator.textContent).toContain("F4");
    expect(textarea.getAttribute("aria-keyshortcuts")).toBe("F4");
    fireEvent.click(indicator);
    expect(fireEvent.keyDown(textarea, { key: "MicrophoneVolumeMute" })).toBe(
      true,
    );
    expect(voice.start).not.toHaveBeenCalled();
    fireEvent.change(textarea, { target: { value: "Hello" } });
    fireEvent.keyDown(textarea, { key: "F4" });
    expect(voice.start).toHaveBeenCalledOnce();
    voice.isRecording = true;
    voice.isListening = true;
    rerender();
    expect(indicator.textContent).toContain("Recording voice input");
    fireEvent.click(indicator);
    expect(voice.stop).not.toHaveBeenCalled();
    fireEvent.keyDown(textarea, { key: "F4" });
    expect(voice.stop).toHaveBeenCalledWith("insert");
    act(
      () =>
        void vi
          .mocked(useVoiceInput)
          .mock.calls.at(-1)?.[0]
          .onTranscript("world", "insert"),
    );
    expect((textarea as HTMLTextAreaElement).value).toBe("Hello world");
    expect(send).not.toHaveBeenCalled();
    expect(mainVoice).not.toHaveBeenCalled();
  });
});
