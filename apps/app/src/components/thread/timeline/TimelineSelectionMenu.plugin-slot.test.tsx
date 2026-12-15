// @vitest-environment jsdom

import type { ComponentProps } from "react";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ExperimentalSelectionMenuProps } from "@get-bb/plugin-sdk";
import {
  resetPluginSlotStoreForTest,
  setPluginSlotRegistrations,
} from "@/lib/plugin-slots";
import { makePluginRegistrationSet as registrationSet } from "@/test/fixtures/plugins";
import { resetAllCrashedPluginSlotsForTest } from "@/components/plugin/PluginSlotMount";
import { TimelineSelectionMenu } from "./TimelineSelectionMenu";
import type { MessageProseSelection } from "./SelectableMessageProse";
import type { ThreadTimelineMessageAction } from "./types";

function makeSelection(
  overrides: Partial<MessageProseSelection> = {},
): MessageProseSelection {
  return {
    text: "selected text",
    rect: new DOMRect(10, 10, 100, 20),
    sourceSeqEnd: 12,
    ...overrides,
  };
}

const action = (
  overrides: Partial<ThreadTimelineMessageAction> = {},
): ThreadTimelineMessageAction => ({
  key: "act/1",
  pluginId: "alpha",
  icon: "Sparkles",
  label: "Act",
  placement: "selection",
  disabled: false,
  run: vi.fn(async () => {}),
  ...overrides,
});

function renderMenu(
  props: Partial<ComponentProps<typeof TimelineSelectionMenu>> = {},
) {
  const handlers = {
    onSendQuestion: vi.fn(async () => {}),
    onDraftQuestion: vi.fn(),
    onAddToChat: vi.fn(),
    onDismiss: vi.fn(),
  };
  const view = render(
    <MemoryRouter>
      <TimelineSelectionMenu
        surface="thread"
        selection={makeSelection()}
        {...handlers}
        {...props}
      />
    </MemoryRouter>,
  );
  return { ...view, ...handlers };
}

function PluginMenu(props: ExperimentalSelectionMenuProps) {
  return (
    <div data-testid="plugin-menu">
      <span data-testid="surface">{props.surface}</span>
      <span data-testid="sel-text">{props.selection.text}</span>
      <span data-testid="sel-markdown">{props.selection.markdown ?? ""}</span>
      <span data-testid="anchor-side">{props.selection.anchorSide}</span>
      <span data-testid="actions">
        {props.actions.map((item) => item.label).join(",")}
      </span>
      <span data-testid="voice">
        {props.voice === undefined ? "none" : "bridge"}
      </span>
      <button
        type="button"
        onClick={() => void props.callbacks.send?.("asked")}
      >
        send
      </button>
      <button
        type="button"
        onClick={() => props.callbacks.addToDraft?.("drafted")}
      >
        draft
      </button>
      <button
        type="button"
        onClick={() => props.callbacks.addToChat?.("chatted")}
      >
        chat
      </button>
      <button
        type="button"
        onClick={() => void props.callbacks.replyInSideChat?.("sided")}
      >
        side
      </button>
      <button type="button" onClick={() => props.callbacks.dismiss()}>
        dismiss
      </button>
      <button type="button" onClick={() => void props.actions[0]?.run()}>
        run-first
      </button>
    </div>
  );
}

afterEach(() => {
  cleanup();
  resetPluginSlotStoreForTest();
  resetAllCrashedPluginSlotsForTest();
  vi.restoreAllMocks();
});

describe("TimelineSelectionMenu plugin selection menu slot", () => {
  it("renders the registered plugin component with selection, surface, actions and callbacks", async () => {
    setPluginSlotRegistrations(
      "pretty",
      registrationSet({
        selectionMenus: [{ id: "pretty", component: PluginMenu }],
      }),
    );
    const actions = [action()];
    const view = renderMenu({ actions });

    await waitFor(() => expect(screen.getByTestId("plugin-menu")).toBeTruthy());
    expect(screen.getByTestId("surface").textContent).toBe("thread");
    expect(screen.getByTestId("sel-text").textContent).toBe("selected text");
    expect(screen.getByTestId("anchor-side").textContent).toBe("top");
    expect(screen.getByTestId("actions").textContent).toBe("Act");
    expect(screen.getByTestId("voice").textContent).toBe("bridge");

    fireEvent.click(screen.getByText("send"));
    expect(view.onSendQuestion).toHaveBeenCalledWith("selected text", "asked");
    await waitFor(() => expect(view.onDismiss).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getByText("draft"));
    expect(view.onDraftQuestion).toHaveBeenCalledWith(
      "selected text",
      "drafted",
    );

    fireEvent.click(screen.getByText("chat"));
    expect(view.onAddToChat).toHaveBeenCalledWith("chatted");

    fireEvent.click(screen.getByText("run-first"));
    expect(actions[0].run).toHaveBeenCalledWith("selection");

    fireEvent.click(screen.getByText("dismiss"));
    expect(view.onDismiss).toHaveBeenCalled();
  });

  it("offers the side-chat callback only when a side-chat action is present", async () => {
    setPluginSlotRegistrations(
      "pretty",
      registrationSet({
        selectionMenus: [{ id: "pretty", component: PluginMenu }],
      }),
    );
    const sideChat = action({
      key: "side-chat/reply-in-side-chat/1",
      pluginId: "side-chat",
      label: "Reply in side chat",
    });
    const onReplyInSideChat = vi.fn(async () => {});
    renderMenu({ actions: [sideChat], onReplyInSideChat });

    await waitFor(() => expect(screen.getByTestId("plugin-menu")).toBeTruthy());
    expect(screen.getByText("side")).toBeTruthy();
    fireEvent.click(screen.getByText("side"));
    expect(onReplyInSideChat).toHaveBeenCalledWith("sided");
  });

  it("passes the mount-point surface through to the plugin component", async () => {
    setPluginSlotRegistrations(
      "pretty",
      registrationSet({
        selectionMenus: [{ id: "pretty", component: PluginMenu }],
      }),
    );
    renderMenu({ surface: "terminal" });
    await waitFor(() => expect(screen.getByTestId("plugin-menu")).toBeTruthy());
    expect(screen.getByTestId("surface").textContent).toBe("terminal");
  });

  it("keeps the built-in question form when no plugin registers a menu", async () => {
    renderMenu();
    await waitFor(() =>
      expect(
        screen.getByRole("textbox", { name: "Ask about selection" }),
      ).toBeTruthy(),
    );
    expect(screen.queryByTestId("plugin-menu")).toBeNull();
  });

  it("falls back to the built-in contents when the plugin component crashes", async () => {
    setPluginSlotRegistrations(
      "pretty",
      registrationSet({
        selectionMenus: [
          {
            id: "pretty",
            component: () => {
              throw new Error("boom");
            },
          },
        ],
      }),
    );
    renderMenu();
    await waitFor(() =>
      expect(
        screen.getByRole("textbox", { name: "Ask about selection" }),
      ).toBeTruthy(),
    );
    expect(screen.queryByTestId("plugin-menu")).toBeNull();
  });

  it("picks the lexically first plugin when two register a menu", async () => {
    const ZetaMenu = () => <div data-testid="zeta-menu" />;
    setPluginSlotRegistrations(
      "zeta",
      registrationSet({ selectionMenus: [{ id: "z", component: ZetaMenu }] }),
    );
    setPluginSlotRegistrations(
      "alpha",
      registrationSet({ selectionMenus: [{ id: "a", component: PluginMenu }] }),
    );
    renderMenu();
    await waitFor(() => expect(screen.getByTestId("plugin-menu")).toBeTruthy());
    expect(screen.queryByTestId("zeta-menu")).toBeNull();
  });
});
