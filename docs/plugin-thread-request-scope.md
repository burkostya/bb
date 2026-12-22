# Scope plugin commands and panel calls to a thread

These experimental contracts are opt-in. Ordinary plugin commands and RPC
methods keep their existing behavior. The [server integration fixture][test]
exercises both paths using a synthetic workspace, browser pairing and review.

## From an agent: the assigned execution workspace

Register with `experimental_requireThreadExecution: true` (also accepted by
`defineCli`). The command still runs on the BB server. Before invoking it BB
requires a verified agent request, a non-archived thread and a ready assigned
execution environment in that thread's project. Other linked workspaces,
project defaults, and the CLI's cwd are not alternatives. If the CLI includes
thread or project hints, they must match. Cwd is not forwarded. A normal
terminal invocation, including one with hand-supplied thread flags, cannot
provide this binding. The CLI uses the server address supplied by the agent
runtime to scope its thread proof; `BB_SERVER_URL` cannot retarget an agent
call to a different origin, and the CLI does not follow redirects. After an
upgrade, restart agent sessions that were started before BB supplied this
binding. Do not copy thread credentials or set the binding by hand.

```ts
bb.cli.register({
  name: "review",
  summary: "Open the current agent thread's document",
  experimental_requireThreadExecution: true,
  async run(_argv, ctx) {
    const execution = ctx.experimental_threadExecution;
    if (!execution) {
      return {
        exitCode: 1,
        stderr: "This command requires verified thread execution.",
      };
    }
    const { hostId, root } = execution;
    const file = await bb.sdk.files.read({
      hostId,
      rootPath: root,
      path: `${root.replace(/[\\/]$/u, "")}/note.md`,
      ...(ctx.signal ? { signal: ctx.signal } : {}),
    });
    // Use this document only for this execution.threadId. Do not send its
    // contents to CLI output or share it on another origin by default.
    return { exitCode: 0, stdout: `Read ${file.sizeBytes} bytes.` };
  },
});
```

Run `bb review` or `bb plugin run <plugin-id>` from a BB agent thread. The
execution metadata includes `threadId`, `projectId`, `environmentId`, `hostId`,
and an absolute `root` on that host. It is not a live lease or a filesystem
sandbox. For files, use a host-scoped primitive with the supplied root; never
pass a CLI-controlled root. The example uses a fixed relative file name and the
standard daemon read (which checks path containment, regular-file status and
its normal read limits). A plugin accepting user-provided paths must validate
them and enforce its own input budget. Check for the execution field even when
using the opt-in flag: older cores may ignore the flag.

## From a panel: a browser owner reading the selected thread

Use the selected thread ID as RPC input, not as evidence of authorization.
Call the guard before reading or issuing any browser-only review data. BB
checks a verified browser credential (or a trusted BB Connect session), then
uses the same single-owner thread lookup as `GET /api/v1/threads/:id`. CLI,
agent, plugin, machine and ambient open-mode calls do not qualify. This checks
browser-session authority, not physical human identity. BB's existing
request-origin protection also remains in force but is not authentication.

```ts
import {
  defineRpcContract,
  experimental_PluginRpcRefusal,
} from "@get-bb/plugin-sdk";
import { z } from "zod";

const contract = defineRpcContract({
  open: {
    input: z.object({
      threadId: z.string().min(1),
      reviewId: z.string().min(1),
    }),
    output: z.object({ status: z.literal("ready") }),
  },
});

bb.rpc.register(contract, {
  async open(input, ctx) {
    const requireBrowser = ctx.experimental_requireBrowserOwnerForThread;
    if (!requireBrowser) {
      throw new experimental_PluginRpcRefusal({
        code: "forbidden",
        message: "Browser-owner verification is unavailable.",
      });
    }
    requireBrowser(input.threadId);
    // The plugin, not BB, checks the exact active review ID, its thread and expiry.
    await requireActiveReviewForThread(input);
    return { status: "ready" };
  },
});
```

In a V1 tab component, use `const rpc = useRpc<typeof contract>()` from
`@get-bb/plugin-sdk/app`, then call `rpc.call("open", { threadId, reviewId })`
using that tab's selected thread. With `/next`, keep `ctx.provide` and the projected
service: in its handler require `call.kind === "remote"` and the presence of
`call.requireBrowserOwnerForThread`, then call it with the validated ID. A
local service call must not fall through. Missing support must fail closed.
The guard is scoped to the current RPC handler and returns no auth data. Never
forward a BB cookie or API token to a review origin; a separate review-origin
handoff, if needed, is plugin-owned.

[test]: ../apps/server/test/services/plugins/plugin-request-scope.test.ts
