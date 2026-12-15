// @vitest-environment jsdom

import { useEffect } from "react";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { registerComposerPlugin } from "@/test/fixtures/composer-plugin";
import { ComposerTestProviders } from "@/test/fixtures/composer-test-providers";
import { defaultAppSettings, pluginCommandId } from "@bb/domain";
import {
  AppCommandProvider,
  useAppCommandContext,
  useAppCommandRunner,
  type AppCommandRunner,
} from "@/components/commands/AppCommandProvider";
import {
  resetPluginSlotStoreForTest,
  setPluginSlotRegistrations,
} from "@/lib/plugin-slots";
import { makePluginRegistrationSet } from "@/test/fixtures/plugins";
import {
  PluginComposerHostProvider,
  type PluginComposerHost,
} from "@/components/plugin/plugin-composer-host";
import { ControlledComposerBox } from "@/test/fixtures/controlled-composer-box";
import type { PromptVoiceConfig } from "./ComposerBox";
import { testTypeaheadConfig } from "@/test/fixtures/composer-search";
import type {
  ExperimentalComposerCommandRegistration,
  PluginComposerScope,
} from "@get-bb/plugin-sdk";

const SHORTCUT = {
  mod: false,
  meta: false,
  alt: false,
  shift: false,
  control: true,
};

vi.mock("@/hooks/queries/system-queries", () => ({
  useSystemConfig: () => ({
    data: {
      experiments: {},
      generalSettings: { ...defaultAppSettings },
      keybindings: [
        {
          command: "composer.focus",
          desktopOnly: false,
          shortcut: { ...SHORTCUT, key: "c" },
          when: {
            all: ["mainSurface", "promptAvailable"],
            none: ["modalOpen", "terminalFocus", "browserFocus"],
          },
        },
        {
          command: "composer.voice.toggle",
          desktopOnly: false,
          shortcut: { ...SHORTCUT, control: false, key: "F4" },
          when: {
            all: ["mainSurface", "promptAvailable"],
            none: ["modalOpen", "terminalFocus", "browserFocus"],
          },
        },
      ],
    },
  }),
}));

vi.mock("@/lib/bb-desktop", () => ({
  getBbDesktopInfo: () => null,
}));

const PLUGIN_COMMAND = pluginCommandId("saved-prompts", "search");
const EMPTY_DRAFT = { text: "", mentions: [], attachments: [] };

function registerPluginCommand(
  runs: string[],
  availability: Pick<
    ExperimentalComposerCommandRegistration,
    "scopes" | "isAvailable"
  > = {},
) {
  setPluginSlotRegistrations(
    "saved-prompts",
    makePluginRegistrationSet({
      commandPaletteActions: [
        {
          target: "composer",
          id: "search",
          title: "Search saved prompts",
          defaultShortcut: { ...SHORTCUT, key: "r" },
          ...availability,
          run: ({ composer }) => {
            runs.push(composer.key);
          },
        },
      ],
    }),
  );
}

function Composer({
  composerKey,
  role,
  scope = { kind: "new-thread", projectId: null },
  onFocusCommand,
  suppressPluginComposerCustomizations = false,
  voice,
}: {
  composerKey: string;
  role: "primary" | "secondary";
  scope?: PluginComposerScope;
  onFocusCommand(): void;
  suppressPluginComposerCustomizations?: boolean;
  voice?: PromptVoiceConfig;
}) {
  const host: PluginComposerHost = {
    scope,
    textEffectKey: composerKey,
    getCurrent: () => EMPTY_DRAFT,
    subscribeDraft: () => () => {},
    setDraft: () => {},
    focus: () => {},
  };
  return (
    <PluginComposerHostProvider value={host}>
      <div
        data-testid={composerKey}
        data-app-composer=""
        data-app-composer-role={role}
      >
        <ControlledComposerBox
          surface="thread"
          value=""
          mentionRanges={[]}
          onChange={vi.fn()}
          onSubmit={vi.fn()}
          onFocusCommand={onFocusCommand}
          suppressPluginComposerCustomizations={
            suppressPluginComposerCustomizations
          }
          voice={voice}
          autoFocus={false}
          mentionMenuPlacement="bottom"
          typeahead={testTypeaheadConfig()}
        />
      </div>
    </PluginComposerHostProvider>
  );
}

function PromptAvailable() {
  useAppCommandContext("promptAvailable", true);
  return null;
}

function RunnerProbe({
  onRunner,
}: {
  onRunner(runner: AppCommandRunner): void;
}) {
  const runner = useAppCommandRunner();
  useEffect(() => onRunner(runner), [onRunner, runner]);
  return null;
}

function mockVoice(state: PromptVoiceConfig["state"]) {
  return {
    state,
    delivery: "insert",
    microphoneWarning: null,
    isSupported: true,
    stream: null,
    failedRecordings: [],
    levels: null,
    start: vi.fn(),
    stop: vi.fn(),
    send: vi.fn(),
    retry: vi.fn(),
    discard: vi.fn(),
    download: vi.fn(),
    cancel: vi.fn(),
  } satisfies PromptVoiceConfig;
}

function renderComposers(voice?: {
  main: PromptVoiceConfig;
  side: PromptVoiceConfig;
}) {
  const focused: string[] = [];
  const runner: { current: AppCommandRunner | null } = { current: null };
  const view = render(
    <ComposerTestProviders>
      <AppCommandProvider>
        <PromptAvailable />
        <RunnerProbe
          onRunner={(next) => {
            runner.current = next;
          }}
        />
        <Composer
          composerKey="main"
          role="primary"
          onFocusCommand={() => focused.push("main")}
          voice={voice?.main}
        />
        <Composer
          composerKey="side"
          role="secondary"
          scope={{
            kind: "thread",
            threadId: "thr_side",
            projectId: "proj_side",
            environmentId: null,
          }}
          onFocusCommand={() => focused.push("side")}
          voice={voice?.side}
        />
        <Composer
          composerKey="sent-message"
          role="secondary"
          onFocusCommand={() => focused.push("sent-message")}
          suppressPluginComposerCustomizations
        />
        <button type="button">Elsewhere</button>
        <div data-app-terminal="" tabIndex={-1}>
          Terminal
        </div>
      </AppCommandProvider>
    </ComposerTestProviders>,
  );
  const editorIn = (composerKey: string) => {
    const editor = view
      .getByTestId(composerKey)
      .querySelector<HTMLElement>("[contenteditable]");
    if (editor === null) throw new Error(`${composerKey} editor is missing`);
    return editor;
  };
  return { view, runner, focused, editorIn };
}

function press(
  target: HTMLElement,
  key: string,
  options: KeyboardEventInit = { ctrlKey: true },
): KeyboardEvent {
  target.focus();
  const event = new KeyboardEvent("keydown", {
    bubbles: true,
    cancelable: true,
    key,
    ...options,
  });
  act(() => {
    target.dispatchEvent(event);
  });
  return event;
}

afterEach(() => {
  cleanup();
  resetPluginSlotStoreForTest();
});

beforeEach(async () => {
  await registerComposerPlugin();
});

describe("composer commands", () => {
  it("runs core and plugin commands in the composer holding the caret", () => {
    const runs: string[] = [];
    registerPluginCommand(runs);
    const { focused, editorIn } = renderComposers();

    press(editorIn("main"), "r");
    press(editorIn("main"), "c");

    expect(runs).toEqual(["main"]);
    expect(focused).toEqual(["main"]);
  });

  it("runs in a secondary composer only while it holds the caret", () => {
    const runs: string[] = [];
    registerPluginCommand(runs);
    const { view, focused, editorIn } = renderComposers();

    press(editorIn("side"), "r");
    press(editorIn("side"), "c");
    const elsewhere = view.getByRole("button", { name: "Elsewhere" });
    const event = press(elsewhere, "r");
    press(elsewhere, "c");

    expect(runs).toEqual(["side", "main"]);
    expect(focused).toEqual(["side", "main"]);
    expect(event.defaultPrevented).toBe(true);
  });

  it("runs in a composer that mounts no plugin customizations, like the sent-message editor", () => {
    const runs: string[] = [];
    registerPluginCommand(runs);
    const { editorIn } = renderComposers();

    press(editorIn("sent-message"), "r");

    expect(runs).toEqual(["sent-message"]);
  });

  it("runs a scoped command only in composers of its scopes and leaves other composers' keys to bb", () => {
    const runs: string[] = [];
    registerPluginCommand(runs, { scopes: ["thread"] });
    const { runner, editorIn } = renderComposers();

    const outOfScope = press(editorIn("main"), "r");
    press(editorIn("side"), "r");

    expect(runs).toEqual(["side"]);
    expect(outOfScope.defaultPrevented).toBe(false);
    expect(
      runner.current?.isCommandAvailable(PLUGIN_COMMAND, editorIn("main")),
    ).toBe(false);
    expect(
      runner.current?.isCommandAvailable(PLUGIN_COMMAND, editorIn("side")),
    ).toBe(true);
  });

  it("asks isAvailable with the handling composer before the palette lists it or a key runs it", () => {
    const runs: string[] = [];
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    registerPluginCommand(runs, {
      isAvailable: ({ composer }) => {
        if (composer.key === "sent-message") throw new Error("boom");
        return composer.key !== "main";
      },
    });
    const { runner, editorIn } = renderComposers();

    const unavailable = press(editorIn("main"), "r");
    const throwing = press(editorIn("sent-message"), "r");
    press(editorIn("side"), "r");

    expect(runs).toEqual(["side"]);
    expect(unavailable.defaultPrevented).toBe(false);
    expect(throwing.defaultPrevented).toBe(false);
    expect(
      runner.current?.isCommandAvailable(PLUGIN_COMMAND, editorIn("main")),
    ).toBe(false);
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('composer command "search" isAvailable failed'),
    );
    warn.mockRestore();
  });

  it("leaves the terminal's shortcut alone", () => {
    const runs: string[] = [];
    registerPluginCommand(runs);
    const { view } = renderComposers();

    const event = press(view.getByText("Terminal"), "r");

    expect(runs).toEqual([]);
    expect(event.defaultPrevented).toBe(false);
  });

  it("starts F4 dictation in the primary composer and stops the focused secondary recording without sending", () => {
    const main = mockVoice("idle");
    const side = mockVoice("recording");
    const { view, editorIn } = renderComposers({ main, side });
    const elsewhere = view.getByRole("button", { name: "Elsewhere" });

    expect(
      view
        .getByRole("button", { name: "Start voice input" })
        .getAttribute("aria-keyshortcuts"),
    ).toBe("F4");
    expect(press(elsewhere, "F4", {}).defaultPrevented).toBe(true);
    expect(press(editorIn("side"), "F4", {}).defaultPrevented).toBe(true);

    expect(main.start).toHaveBeenCalledOnce();
    expect(main.stop).not.toHaveBeenCalled();
    expect(side.start).not.toHaveBeenCalled();
    expect(side.stop).toHaveBeenCalledOnce();
    expect(side.send).not.toHaveBeenCalled();
  });

  it("does not start a new dictation from key repeat, a terminal, or a composer already transcribing", () => {
    const main = mockVoice("idle");
    const side = mockVoice("transcribing");
    const { view, editorIn } = renderComposers({ main, side });

    expect(
      press(editorIn("main"), "F4", { repeat: true }).defaultPrevented,
    ).toBe(false);
    expect(press(view.getByText("Terminal"), "F4", {}).defaultPrevented).toBe(
      false,
    );
    press(editorIn("side"), "F4", {});

    expect(main.start).not.toHaveBeenCalled();
    expect(side.start).not.toHaveBeenCalled();
    expect(side.stop).not.toHaveBeenCalled();
  });

  it("dispatches a palette invocation to the composer focused when it opened", () => {
    const runs: string[] = [];
    registerPluginCommand(runs);
    const { view, runner, editorIn } = renderComposers();
    view.getByRole("button", { name: "Elsewhere" }).focus();
    const main = editorIn("main");

    expect(runner.current?.isCommandAvailable(PLUGIN_COMMAND, main)).toBe(true);
    act(() => {
      runner.current?.dispatch(PLUGIN_COMMAND, main);
    });

    expect(runs).toEqual(["main"]);
  });
});
