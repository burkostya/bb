// @vitest-environment jsdom
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";
import {
  experimental_makeActionContext,
  experimental_makePanelController,
} from "@get-bb/plugin-sdk/testing";

const app = await loadPluginApp(() => import("./app"));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("SideChatPanel", () => {
  const params = {
    threadId: "thr_fork",
    sourceThreadId: "thr_src",
    sourceMessageText: "the **anchor** message",
    sourceSeqEnd: 7,
  };

  it("send-to-main sends the message text to the source thread, queueing it if that thread is busy", async () => {
    const send = vi.fn(async () => ({ ok: true, delivery: "sent" }) as never);
    const slot = renderSlot(
      app.threadPanelActions[0]!,
      { threadId: "thr_src", environment: null, params },
      { rpc: {}, sdk: { threads: { send } } },
    );

    fireEvent.click(
      slot.getByTestId("bb-thread-chat-experimental-action-send-to-main"),
    );

    await waitFor(() => {
      expect(send).toHaveBeenCalledWith({
        threadId: "thr_src",
        mode: "queue-if-active",
        input: [{ type: "text", text: "test message text", mentions: [] }],
        senderThreadId: "thr_fork",
      });
    });
    expect(slot.rpcCalls).toEqual([]);
  });

  it("opens at the selected quote and adds the question to the side draft exactly once without sending", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({ ok: true, result: { threadId: "thr_fork" } }),
          ),
      ),
    );
    const openTab = vi.fn(() => true);
    const context = experimental_makeActionContext({
      panel: experimental_makePanelController({ openTab }),
    });
    const item = app.messageActions[0]!.experimental_selectionItem?.({
      ...context,
      message: {
        id: "msg_1",
        threadId: "thr_src",
        role: "assistant",
        text: "Whole message",
        sourceSeqEnd: 7,
        experimental_messageSeq: 7,
        experimental_settled: true,
        experimental_attachments: [],
        experimental_imageUrls: [],
      },
      requestEdit: null,
      data: undefined,
      selection: {
        text: "Selected quote",
        markdown: "Selected quote",
        internal_DO_NOT_USE_selectionQuestion: "Why?",
      },
    });
    expect(item?.label).toBe("Reply in side chat");
    await item?.run({ invokedFrom: "selection", confirm: () => {} });
    expect(openTab).toHaveBeenCalledWith(
      expect.objectContaining({
        params: { ...params, sourceMessageText: "Selected quote" },
      }),
    );
    const renderPanel = () =>
      renderSlot(
        app.threadPanelActions[0]!,
        { threadId: "thr_src", environment: null, params },
        {
          composer: {
            scope: {
              kind: "thread",
              threadId: "thr_fork",
              projectId: "prj_src",
              environmentId: null,
            },
            text: "Unsent draft",
          },
        },
      );
    const slot = renderPanel();
    expect(slot.composer.text).toBe("Unsent draft\n\nWhy?");
    expect(slot.composer.submits).toEqual([]);
    slot.unmount();
    expect(renderPanel().composer.text).toBe("Unsent draft");
  });

  it("reports a missing thread reference for malformed params", () => {
    const slot = renderSlot(
      app.threadPanelActions[0]!,
      { threadId: "thr_src", environment: null, params: { bogus: true } },
      { rpc: {} },
    );
    expect(slot.getByRole("alert").textContent).toContain(
      "missing its thread reference",
    );
  });
});
