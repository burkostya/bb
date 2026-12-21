import {
  getEnvironment,
  getNonDestroyedHost,
  getOwnerUserId,
  type DbConnection,
} from "@bb/db";
import { normalizeHostPath } from "@bb/domain";
import type { ExperimentalPluginCliThreadExecution } from "@get-bb/plugin-sdk";
import type { Context } from "hono";
import { ApiError } from "../../errors.js";
import { getRequestAccess } from "../../request-access.js";
import { getRequestSource, type RequestSource } from "../../request-context.js";
import { requirePublicThread } from "../lib/entity-lookup.js";

export function verifiedCliThreadExecution(
  db: DbConnection,
  source: RequestSource | undefined,
  hints: { threadId?: string | null; projectId?: string | null },
):
  | { execution: ExperimentalPluginCliThreadExecution }
  | { code: string; message: string } {
  if (source?.kind !== "agent") {
    return {
      code: "plugin_cli_agent_required",
      message: "Run this command from a verified BB agent thread.",
    };
  }
  const unavailable = {
    code: "plugin_cli_execution_unavailable",
    message: "This agent thread has no ready execution workspace.",
  };
  let thread: ReturnType<typeof requirePublicThread>;
  try {
    thread = requirePublicThread(db, source.threadId);
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return unavailable;
    throw error;
  }
  if (thread.archivedAt !== null) return unavailable;
  if (
    (hints.threadId !== undefined && hints.threadId !== thread.id) ||
    (hints.projectId !== undefined && hints.projectId !== thread.projectId)
  ) {
    return {
      code: "plugin_cli_binding_mismatch",
      message: "The CLI context does not match the verified agent thread.",
    };
  }
  if (thread.environmentId === null) return unavailable;
  const environment = getEnvironment(db, thread.environmentId);
  if (
    environment?.status !== "ready" ||
    environment.teardownStatus !== null ||
    environment.projectId !== thread.projectId ||
    !environment.path
  ) {
    return unavailable;
  }
  const root = normalizeHostPath(environment.path);
  const host = getNonDestroyedHost(db, environment.hostId);
  if (root === null || host === null || host.suspendedAt !== null)
    return unavailable;
  return {
    execution: {
      threadId: thread.id,
      projectId: thread.projectId,
      environmentId: environment.id,
      hostId: host.id,
      root,
    },
  };
}

export function isBrowserOwnerRequest(
  context: Context,
  db: DbConnection,
): boolean {
  const source = getRequestSource(context);
  if (
    source.kind === "plugin" ||
    source.kind === "agent" ||
    source.kind === "cli"
  )
    return false;
  const access = getRequestAccess(context);
  if (access.kind !== "owner") return false;
  if (access.via === "connect") return true;
  if (access.via !== "credential") return false;
  const { kind, userId } = access.credential;
  return (
    (kind === "browser" ||
      kind === "local-browser" ||
      kind === "device-browser") &&
    userId === getOwnerUserId(db)
  );
}
