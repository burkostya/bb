import {
  createNodeBbSdk,
  createNodeWebsocketFactory,
  type BbSdk,
} from "@bb/sdk/node";
import {
  CALLER_THREAD_HEADER_NAME,
  CALLER_THREAD_TOKEN_HEADER_NAME,
  CLI_REQUEST_HEADER_NAME,
  THREAD_SERVER_URL_ENV_NAME,
  THREAD_TOKEN_ENV_NAME,
} from "@bb/config/app-surface";
import { loadCliServerHeaders } from "@bb/config/cli";
import type { Dispatcher } from "undici";
import { resolveContextThreadId } from "./context-env.js";
import {
  deviceRequestHeaders,
  freshDeviceCredential,
  isRetryableDeviceFailure,
  resolveServerAuthorization,
  websocketHeaders,
  type ServerAuthorization,
} from "./server-auth.js";

type CliRequestInit = RequestInit & { dispatcher?: Dispatcher };

function requestUrl(input: RequestInfo | URL): string {
  return input instanceof Request ? input.url : String(input);
}

function requestMethod(input: RequestInfo | URL, init?: RequestInit): string {
  return (
    init?.method ?? (input instanceof Request ? input.method : "GET")
  ).toUpperCase();
}

function isReplayableBody(body: RequestInit["body"]): boolean {
  return (
    body === undefined ||
    body === null ||
    typeof body === "string" ||
    body instanceof URLSearchParams ||
    body instanceof FormData ||
    body instanceof Blob ||
    body instanceof ArrayBuffer
  );
}

function httpOrigin(url: string): string | null {
  if (!URL.canParse(url)) return null;
  const parsed = new URL(url);
  return parsed.protocol === "http:" || parsed.protocol === "https:"
    ? parsed.origin
    : null;
}

export async function cliFetch(
  input: RequestInfo | URL,
  init?: CliRequestInit,
): Promise<Response> {
  const url = requestUrl(input);
  const threadServer = process.env[THREAD_SERVER_URL_ENV_NAME];
  if (threadServer !== undefined) {
    const origin = httpOrigin(threadServer);
    if (origin === null || origin !== httpOrigin(url)) {
      throw new Error(
        "This agent CLI can only contact its own BB server. Remove the BB_SERVER_URL override.",
      );
    }
  }
  const headers = new Headers(loadCliServerHeaders());
  new Headers(init?.headers).forEach((value, name) => {
    headers.set(name, value);
  });
  headers.set(CLI_REQUEST_HEADER_NAME, "1");
  headers.delete(CALLER_THREAD_HEADER_NAME);
  headers.delete(CALLER_THREAD_TOKEN_HEADER_NAME);
  const callerThreadId = resolveContextThreadId();
  if (callerThreadId !== undefined) {
    headers.set(CALLER_THREAD_HEADER_NAME, callerThreadId);
    const token = process.env[THREAD_TOKEN_ENV_NAME];
    if (threadServer !== undefined && token) {
      headers.set(CALLER_THREAD_TOKEN_HEADER_NAME, token);
    }
  }
  const request = { ...init, redirect: "error" as const };
  const auth: ServerAuthorization = headers.has("authorization")
    ? { kind: "none" }
    : resolveServerAuthorization(url);
  if (auth.kind === "local") {
    headers.set("authorization", auth.authorization);
    return fetch(input, { ...request, headers });
  }
  if (auth.kind === "none") return fetch(input, { ...request, headers });
  const method = requestMethod(input, init);
  const send = async (forceRenew: boolean): Promise<Response> => {
    const credential = await freshDeviceCredential(auth, { forceRenew });
    const signed = new Headers(headers);
    for (const [name, value] of Object.entries(
      await deviceRequestHeaders(credential, method, url),
    )) {
      signed.set(name, value);
    }
    return fetch(input, { ...request, headers: signed });
  };
  const response = await send(false);
  if (
    isReplayableBody(init?.body) &&
    (await isRetryableDeviceFailure(response))
  ) {
    return send(true);
  }
  return response;
}

function cliSdkFetch(timeoutMs: number | undefined): typeof cliFetch {
  return (input, init) => {
    if (timeoutMs === undefined) return cliFetch(input, init);
    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    return cliFetch(input, {
      ...init,
      signal: init?.signal
        ? AbortSignal.any([init.signal, timeoutSignal])
        : timeoutSignal,
    });
  };
}

export function createCliBbSdk(baseUrl: string, timeoutMs?: number): BbSdk {
  return createNodeBbSdk({
    baseUrl,
    fetch: cliSdkFetch(timeoutMs),
    websocket: createNodeWebsocketFactory({ headers: websocketHeaders }),
  });
}
