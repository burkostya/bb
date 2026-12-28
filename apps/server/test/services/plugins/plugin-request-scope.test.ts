import { execFile } from "node:child_process";
import { mkdir, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { environments, linkThreadEnvironment, threads } from "@bb/db";
import {
  cliCommand,
  defineCli,
  defineRpcContract,
  experimental_PluginRpcRefusal,
} from "@get-bb/plugin-sdk";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { registerHostRpcResponder } from "../../helpers/host-rpc.js";
import {
  seedEnvironment,
  seedThread,
  seedThreadFixture,
} from "../../helpers/seed.js";
import {
  startTestServer,
  type RunningTestServer,
} from "../../helpers/test-app.js";

const openInput = z.object({
  threadId: z.string().min(1),
  reviewId: z.string(),
});
const openOutput = z.object({ reviewId: z.string() });

describe("opt-in plugin request scopes", () => {
  let server: RunningTestServer;

  beforeEach(async () => {
    server = await startTestServer();
    server.pluginService.bindSdk({ baseUrl: server.baseUrl });
    const modules = join(server.config.dataDir, "node_modules", "@get-bb");
    await mkdir(modules, { recursive: true });
    await symlink(
      fileURLToPath(
        new URL("../../../node_modules/@get-bb/plugin-sdk", import.meta.url),
      ),
      join(modules, "plugin-sdk"),
      "junction",
    );
    for (const id of ["scope", "other"]) {
      const dir = join(server.config.dataDir, id);
      await mkdir(dir);
      await writeFile(
        join(dir, "package.json"),
        JSON.stringify({
          name: `bb-plugin-${id}`,
          version: "0.1.0",
          bb: {
            name: id,
            description: "Test plugin",
            branding: { icon: "Zap" },
            server: "./server.ts",
          },
        }),
      );
      await writeFile(
        join(dir, "server.ts"),
        id === "other"
          ? `
            import { definePlugin, defineService, remote } from "@get-bb/plugin-sdk/next";
            import { experimental_PluginRpcRefusal } from "@get-bb/plugin-sdk";
            import { z } from "zod";
            const viewer = defineService("other:viewer", {
              view: remote({ input: z.object({ threadId: z.string() }), output: z.string() }),
            });
            export default definePlugin({ apply(ctx) {
              ctx.provide(viewer, {
                async view({ threadId }, call) {
                  if (call.kind !== "remote" || !call.requireBrowserOwnerForThread) {
                    throw new experimental_PluginRpcRefusal({ code: "forbidden", message: "Browser verification is required." });
                  }
                  call.requireBrowserOwnerForThread(threadId);
                  return threadId;
                },
              });
            } });`
          : "export default function plugin() {}\n",
      );
      const entry = await server.pluginService.installPath(dir);
      expect(entry.status, entry.statusDetail ?? undefined).toBe("running");
    }
  });

  afterEach(async () => {
    await server.close();
  });

  function api(id: string) {
    const result = server.pluginService.getApi(id);
    if (!result) throw new Error(`Plugin ${id} did not start`);
    return result;
  }

  function post(path: string, body: unknown, headers: HeadersInit = {}) {
    const requestHeaders = new Headers(headers);
    requestHeaders.set("content-type", "application/json");
    return fetch(`${server.baseUrl}/api/v1/${path}`, {
      method: "POST",
      headers: requestHeaders,
      body: JSON.stringify(body),
    });
  }

  function runCli(args: string[], context: NodeJS.ProcessEnv) {
    return new Promise<{ exitCode: number; stdout: string; stderr: string }>(
      (resolve) => {
        execFile(
          process.execPath,
          ["--conditions=source", "--import", "tsx", "src/index.ts", ...args],
          {
            cwd: fileURLToPath(new URL("../../../../cli/", import.meta.url)),
            env: {
              ...process.env,
              BB_CLI: undefined,
              BB_CLI_REEXEC: "1",
              BB_DATA_DIR: server.config.dataDir,
              BB_SERVER_HEADERS: undefined,
              BB_SERVER_URL: server.baseUrl,
              ...context,
            },
            timeout: 15_000,
          },
          (error, stdout, stderr) =>
            resolve({
              exitCode:
                error === null
                  ? 0
                  : typeof error.code === "number"
                    ? error.code
                    : -1,
              stdout,
              stderr,
            }),
        );
      },
    );
  }

  function agentHeaders(threadId: string) {
    return {
      authorization: server.localAuthorization,
      "x-bb-cli": "1",
      "x-bb-caller-thread": threadId,
      "x-bb-caller-thread-token": server.deps.threadTokens.issue(threadId),
    };
  }

  async function pairBrowser() {
    const pairing = await post(
      "access/pairings",
      {},
      { authorization: server.localAuthorization },
    );
    expect(pairing.status).toBe(200);
    const { code } = z.object({ code: z.string() }).parse(await pairing.json());
    const redeemed = await post("access/pairings/redeem", {
      kind: "browser",
      code,
    });
    expect(redeemed.status).toBe(200);
    const cookie = redeemed.headers.get("set-cookie")?.split(";", 1)[0];
    if (!cookie) throw new Error("Expected a browser cookie");
    const { credential } = z
      .object({ credential: z.object({ id: z.string() }) })
      .parse(await redeemed.json());
    return { cookie, credentialId: credential.id };
  }

  it("routes a verified agent's file read to its assigned host and refuses unknown or mismatched bindings before dispatch", async () => {
    const { thread, project, environment, host, session } =
      seedThreadFixture(server);
    const other = seedThreadFixture(server);
    const hostRead = vi.fn();
    registerHostRpcResponder(server, {
      hostId: host.id,
      sessionId: session.id,
      handle({ command }) {
        hostRead(command);
        return {
          ok: true,
          result: {
            path: "/tmp/test-environment/note.md",
            content: "# Fixture",
            contentEncoding: "utf8",
            mimeType: "text/markdown",
            modifiedAtMs: 1,
            sha256: "b".repeat(64),
            sizeBytes: 9,
          },
        };
      },
    });
    const bb = api("scope");
    const ran = vi.fn();
    bb.cli.register(
      defineCli({
        name: "scope",
        summary: "Open the fixture document",
        experimental_requireThreadExecution: true,
        commands: {
          open: cliCommand({
            summary: "Read note.md in the assigned workspace",
            async run(_input, ctx) {
              ran(ctx);
              const execution = ctx.experimental_threadExecution;
              if (!execution)
                return {
                  exitCode: 1,
                  stderr: "Verified thread execution is required",
                };
              const file = await bb.sdk.files.read({
                hostId: execution.hostId,
                rootPath: execution.root,
                path: `${execution.root}/note.md`,
                ...(ctx.signal === undefined ? {} : { signal: ctx.signal }),
              });
              return { exitCode: 0, stdout: file.content };
            },
          }),
        },
      }),
    );
    const agentContext = {
      BB_THREAD_ID: thread.id,
      BB_PROJECT_ID: project.id,
      BB_THREAD_SERVER_URL: `${server.baseUrl}/`,
      BB_THREAD_TOKEN: server.deps.threadTokens.issue(thread.id),
    };
    expect(await runCli(["scope", "open"], agentContext)).toEqual({
      exitCode: 0,
      stdout: "# Fixture\n",
      stderr: "",
    });
    expect(ran).toHaveBeenCalledExactlyOnceWith({
      signal: expect.any(AbortSignal),
      threadId: thread.id,
      projectId: project.id,
      experimental_threadExecution: {
        threadId: thread.id,
        projectId: project.id,
        environmentId: environment.id,
        hostId: host.id,
        root: environment.path,
      },
    });
    expect(hostRead).toHaveBeenCalledExactlyOnceWith({
      type: "host.read_file",
      followRootSymlink: false,
      rootPath: environment.path,
      path: "/tmp/test-environment/note.md",
    });
    ran.mockClear();
    hostRead.mockClear();
    const unbound = await runCli(["plugin", "run", "scope", "open", "--json"], {
      ...agentContext,
      BB_THREAD_SERVER_URL: undefined,
    });
    expect(unbound.exitCode).toBe(1);
    expect(JSON.parse(unbound.stdout)).toMatchObject({
      ok: false,
      error: { code: "plugin_cli_agent_required" },
    });
    api("other").cli.register({
      name: "legacy-scope",
      summary: "Unrestricted fixture",
      run: (_argv, ctx) => ({
        exitCode: 0,
        stdout: ctx.threadId ?? "",
      }),
    });
    expect(
      await runCli(["plugin", "run", "other"], {
        ...agentContext,
        BB_THREAD_SERVER_URL: undefined,
        BB_THREAD_TOKEN: undefined,
      }),
    ).toEqual({ exitCode: 0, stdout: `${thread.id}\n`, stderr: "" });

    const headers = agentHeaders(thread.id);
    const matching = { threadId: thread.id, projectId: project.id };
    const hostless = seedThread(server.deps, { projectId: project.id });
    for (const environmentId of [environment.id, other.environment.id]) {
      linkThreadEnvironment(server.db, {
        threadId: hostless.id,
        environmentId,
        origin: "attached",
      });
    }
    const provisioningEnvironment = seedEnvironment(server.deps, {
      hostId: host.id,
      projectId: project.id,
      path: "/tmp/provisioning",
      status: "provisioning",
    });
    const provisioning = seedThread(server.deps, {
      projectId: project.id,
      environmentId: provisioningEnvironment.id,
    });
    const archived = seedThread(server.deps, {
      projectId: project.id,
      environmentId: environment.id,
    });
    server.db
      .update(threads)
      .set({ archivedAt: Date.now() })
      .where(eq(threads.id, archived.id))
      .run();
    const cases = [
      {
        body: matching,
        headers: { authorization: server.localAuthorization },
        code: "plugin_cli_agent_required",
      },
      {
        body: matching,
        headers: { ...headers, "x-bb-caller-thread-token": "invalid" },
        code: "plugin_cli_agent_required",
      },
      {
        body: { ...matching, threadId: other.thread.id },
        headers,
        code: "plugin_cli_binding_mismatch",
      },
      {
        body: { ...matching, projectId: other.project.id },
        headers,
        code: "plugin_cli_binding_mismatch",
      },
      { body: { threadId: 123 }, headers, code: "plugin_cli_binding_mismatch" },
      {
        body: {},
        headers: agentHeaders(hostless.id),
        code: "plugin_cli_execution_unavailable",
      },
      {
        body: {},
        headers: agentHeaders(provisioning.id),
        code: "plugin_cli_execution_unavailable",
      },
      {
        body: {},
        headers: agentHeaders(archived.id),
        code: "plugin_cli_agent_required",
      },
    ];
    for (const test of cases) {
      const failure = await post(
        "plugins/scope/cli",
        { argv: ["open", "--json"], ...test.body },
        test.headers,
      );
      const result = z
        .object({
          exitCode: z.literal(1),
          stdout: z.string(),
          stderr: z.string().min(1),
        })
        .parse(await failure.json());
      expect(JSON.parse(result.stdout)).toMatchObject({
        ok: false,
        error: { code: test.code },
      });
    }
    server.db
      .update(environments)
      .set({ teardownStatus: "running" })
      .where(eq(environments.id, environment.id))
      .run();
    const tearingDown = await post(
      "plugins/scope/cli",
      { argv: ["open"] },
      headers,
    );
    expect(await tearingDown.json()).toMatchObject({
      exitCode: 1,
      stderr: "This agent thread has no ready execution workspace.",
    });
    expect(ran).not.toHaveBeenCalled();
    expect(hostRead).not.toHaveBeenCalled();
  }, 30_000);

  it("requires a browser owner for the exact target before checking the plugin's review session", async () => {
    const { thread } = seedThreadFixture(server);
    const other = seedThreadFixture(server).thread;
    const review = {
      id: "active-review",
      threadId: thread.id,
      expiresAt: Number.POSITIVE_INFINITY,
    };
    const lookupReview = vi.fn((threadId: string, reviewId: string) => {
      if (
        threadId !== review.threadId ||
        reviewId !== review.id ||
        review.expiresAt <= Date.now()
      ) {
        throw new experimental_PluginRpcRefusal({
          code: "not_found",
          message: "Review not active for this thread.",
        });
      }
      return { reviewId };
    });
    api("scope").rpc.register(
      defineRpcContract({
        open: { input: openInput, output: openOutput },
        ordinary: { input: z.null(), output: z.boolean() },
      }),
      {
        open(input, ctx) {
          const requireBrowser = ctx.experimental_requireBrowserOwnerForThread;
          if (!requireBrowser)
            throw new experimental_PluginRpcRefusal({
              code: "forbidden",
              message: "This BB does not support browser-owner verification.",
            });
          requireBrowser(input.threadId);
          return lookupReview(input.threadId, input.reviewId);
        },
        ordinary: () => true,
      },
    );
    const { cookie, credentialId } = await pairBrowser();
    const input = { threadId: thread.id, reviewId: "active-review" };
    const open = (headers: HeadersInit, body = input) =>
      post("plugins/scope/rpc/open", body, headers);
    const success = await open({ cookie, origin: server.baseUrl });
    expect(success.status).toBe(200);
    expect(await success.json()).toEqual({
      ok: true,
      result: { reviewId: "active-review" },
    });
    const nextInput = { threadId: thread.id };
    const next = await post("plugins/other/rpc/viewer.view", nextInput, {
      cookie,
    });
    expect(await next.json()).toEqual({ ok: true, result: thread.id });
    expect(
      (await post("plugins/other/rpc/viewer.view", nextInput)).status,
    ).toBe(403);
    const missing = await open(
      { cookie },
      { ...input, threadId: "thr_missing" },
    );
    expect(missing.status).toBe(404);
    expect(lookupReview).toHaveBeenCalledTimes(1);
    for (const target of [
      { ...input, threadId: other.id },
      { ...input, reviewId: "replaced-review" },
    ]) {
      expect((await open({ cookie }, target)).status).toBe(404);
    }
    review.expiresAt = 0;
    expect((await open({ cookie })).status).toBe(404);
    review.expiresAt = Number.POSITIVE_INFINITY;

    const tunnel = {
      "x-bb-tunnel-marker": server.deps.access.tunnelMarker,
      "x-bb-gate-auth": "session",
    };
    expect((await open(tunnel)).status).toBe(200);
    lookupReview.mockClear();
    const deniedHeaders: HeadersInit[] = [
      { origin: server.baseUrl },
      { origin: server.baseUrl, "x-bb-gate-auth": "session" },
      { authorization: server.localAuthorization },
      { cookie, "x-bb-cli": "1" },
      { ...agentHeaders(thread.id), cookie },
      { ...tunnel, "x-bb-gate-auth": "machine" },
    ];
    for (const headers of deniedHeaders) {
      const denied = await open(headers);
      expect(denied.status).toBe(403);
      expect(await denied.json()).toMatchObject({
        ok: false,
        error: { code: "forbidden" },
      });
    }
    await expect(
      api("other").sdk.plugins.callRpc({
        pluginId: "scope",
        method: "open",
        input,
        outputSchema: openOutput,
      }),
    ).rejects.toMatchObject({ code: "forbidden" });
    const revoke = await fetch(
      `${server.baseUrl}/api/v1/access/credentials/${credentialId}`,
      {
        method: "DELETE",
        headers: { authorization: server.localAuthorization },
      },
    );
    expect(revoke.status).toBe(200);
    expect((await open({ cookie })).status).toBe(403);
    expect(lookupReview).not.toHaveBeenCalled();
    expect(
      await (await post("plugins/scope/rpc/ordinary", null)).json(),
    ).toEqual({ ok: true, result: true });
  });
});
