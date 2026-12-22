import { afterEach, describe, expect, it, vi } from "vitest";
import { cliFetch, createCliBbSdk } from "../client.js";

describe("createCliBbSdk", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it.each([
    {
      name: "bound agent",
      threadId: "thr_caller",
      hasToken: true,
      server: "http://server/",
      sendsToken: true,
    },
    {
      name: "no token",
      threadId: "thr_caller",
      hasToken: false,
      server: "http://server/",
      sendsToken: false,
    },
    {
      name: "no thread",
      threadId: undefined,
      hasToken: true,
      server: "http://server/",
      sendsToken: false,
    },
    {
      name: "old unbound runtime",
      threadId: "thr_caller",
      hasToken: true,
      server: undefined,
      sendsToken: false,
    },
  ])(
    "attributes SDK calls from $name without sending unbound tokens",
    async ({ threadId, hasToken, server, sendsToken }) => {
      vi.stubEnv("BB_THREAD_ID", threadId);
      vi.stubEnv(
        "BB_THREAD_TOKEN",
        hasToken ? "synthetic-thread-proof" : undefined,
      );
      vi.stubEnv("BB_THREAD_SERVER_URL", server);
      const fetchMock = vi.fn(
        async (_input: RequestInfo | URL, _init?: RequestInit) =>
          new Response(JSON.stringify({ ok: true, archivedThreadIds: [] }), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
      );
      vi.stubGlobal("fetch", fetchMock);

      await createCliBbSdk("http://server").threads.archive({
        threadId: "thr_target",
      });

      const headers = new Headers(fetchMock.mock.calls[0]?.[1]?.headers);
      expect(headers.get("x-bb-cli")).toBe("1");
      expect(headers.get("x-bb-caller-thread")).toBe(threadId ?? null);
      expect(headers.has("x-bb-caller-thread-token")).toBe(sendsToken);
      expect(fetchMock.mock.calls[0]?.[1]?.redirect).toBe("error");
    },
  );

  it.each([
    {
      name: "SDK requests",
      send: () =>
        createCliBbSdk("http://server").threads.archive({
          threadId: "thr_target",
        }),
    },
    {
      name: "direct server requests",
      send: () => cliFetch("http://server/api/v1/system/config"),
    },
  ])("sends the machine's BB_SERVER_HEADERS on $name", async ({ send }) => {
    vi.stubEnv(
      "BB_SERVER_HEADERS",
      JSON.stringify({ "x-bb-connect-machine": "bbcm_machine" }),
    );
    const fetchMock = vi.fn(
      async (_input: RequestInfo | URL, _init?: RequestInit) =>
        new Response(JSON.stringify({ ok: true, archivedThreadIds: [] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await send();

    const headers = new Headers(fetchMock.mock.calls[0]?.[1]?.headers);
    expect(headers.get("x-bb-connect-machine")).toBe("bbcm_machine");
  });

  it("refuses an agent's server URL override before loading credentials or fetching", async () => {
    vi.stubEnv("BB_THREAD_SERVER_URL", "http://127.0.0.1:3334/");
    vi.stubEnv("BB_SERVER_HEADERS", "not-json");
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    await expect(
      cliFetch("http://127.0.0.1:3335/api/v1/plugins/contributions"),
    ).rejects.toThrow("Remove the BB_SERVER_URL override");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("does not take thread proof from caller-supplied headers", async () => {
    vi.stubEnv("BB_THREAD_ID", undefined);
    vi.stubEnv("BB_THREAD_SERVER_URL", undefined);
    vi.stubEnv(
      "BB_SERVER_HEADERS",
      JSON.stringify({ "x-bb-caller-thread-token": "unbound" }),
    );
    const fetchMock = vi.fn(
      async (_input: RequestInfo | URL, _init?: RequestInit) =>
        new Response(null),
    );
    vi.stubGlobal("fetch", fetchMock);
    await cliFetch("http://server/api/v1/system/config", {
      headers: { "x-bb-caller-thread": "thr_unbound" },
    });
    const headers = new Headers(fetchMock.mock.calls[0]?.[1]?.headers);
    expect(headers.get("x-bb-cli")).toBe("1");
    expect(headers.has("x-bb-caller-thread")).toBe(false);
    expect(headers.has("x-bb-caller-thread-token")).toBe(false);
  });

  it("rejects a malformed BB_SERVER_HEADERS instead of sending no credential", async () => {
    vi.stubEnv("BB_SERVER_HEADERS", "not-json");
    vi.stubGlobal("fetch", vi.fn());

    await expect(
      cliFetch("http://server/api/v1/system/config"),
    ).rejects.toThrow(
      "BB_SERVER_HEADERS must be a JSON object with string values",
    );
  });
});
