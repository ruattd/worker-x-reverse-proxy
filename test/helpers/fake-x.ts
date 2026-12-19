import { vi } from "vitest";

export interface RecordedCall {
  url: URL;
  method: string;
  headers: Headers;
  redirect: string | undefined;
}

export interface ScriptedResponse {
  status?: number;
  body?: unknown;
  rawBody?: string;
  headers?: Record<string, string>;
}

export function jsonResponse(script: ScriptedResponse): Response {
  const headers = new Headers(script.headers);
  if (!headers.has("content-type")) headers.set("content-type", "application/json");
  const status = script.status ?? 200;
  const body = status === 204 ? null : script.rawBody ?? JSON.stringify(script.body ?? {});
  return new Response(body, { status, headers });
}

/**
 * Deterministic fake of X's network boundary. No real credentials or network
 * requests are used by the offline suite.
 */
export function scriptedFetch(handler: (call: RecordedCall, index: number) => Response | Promise<Response>) {
  const calls: RecordedCall[] = [];
  const impl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const call: RecordedCall = {
      url: new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url),
      method: init?.method ?? "GET",
      headers: new Headers(init?.headers),
      redirect: init?.redirect,
    };
    calls.push(call);
    return handler(call, calls.length - 1);
  });
  return { impl, calls };
}

export function guestActivation(token = "guest-token-1", extraHeaders: Record<string, string> = {}): Response {
  return jsonResponse({ body: { guest_token: token }, headers: extraHeaders });
}
