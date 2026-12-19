/** Error envelope shared by every failure produced by this Worker. */
export type HeaderInput = Record<string, string> | Headers | [string, string][];

export interface ProxyErrorInit {
  parameter?: string;
  capability?: string;
  upstream?: unknown;
  requestId?: string;
  headers?: HeaderInput;
}

export class ProxyError extends Error {
  readonly status: number;
  readonly code: string;
  readonly parameter?: string;
  readonly capability?: string;
  readonly upstream?: unknown;
  readonly requestId?: string;
  readonly headers?: HeaderInput;

  constructor(status: number, code: string, message: string, init: ProxyErrorInit = {}) {
    super(message);
    this.name = "ProxyError";
    this.status = status;
    this.code = code;
    this.parameter = init.parameter;
    this.capability = init.capability;
    this.upstream = init.upstream;
    this.requestId = init.requestId;
    this.headers = init.headers;
  }
}

function setCommonHeaders(headers: Headers): void {
  headers.set("content-type", "application/json; charset=utf-8");
  headers.set("cache-control", "no-store");
  headers.set("x-content-type-options", "nosniff");
}

export function jsonResponse(body: unknown, status = 200, extraHeaders?: HeaderInput): Response {
  const headers = new Headers(extraHeaders);
  setCommonHeaders(headers);
  return new Response(JSON.stringify(body), { status, headers });
}

export function errorResponse(error: ProxyError): Response {
  const detail: Record<string, unknown> = {
    code: error.code,
    message: error.message,
    status: error.status,
  };
  if (error.parameter !== undefined) detail.parameter = error.parameter;
  if (error.capability !== undefined) detail.capability = error.capability;
  if (error.requestId !== undefined) detail.request_id = error.requestId;
  if (error.upstream !== undefined) detail.upstream = error.upstream;
  return jsonResponse({ error: detail }, error.status, error.headers);
}

/**
 * Only relay headers that help callers understand rate limits and correlate
 * requests with X support. Never relay cookies, encodings, or arbitrary headers.
 */
export function forwardedUpstreamHeaders(headers: Headers): Headers {
  const forwarded = new Headers();
  for (const [name, value] of headers) {
    const lower = name.toLowerCase();
    if (
      lower === "x-request-id" ||
      lower === "x-transaction-id" ||
      lower === "api-version" ||
      lower === "retry-after" ||
      lower.startsWith("x-rate-limit-") ||
      lower.startsWith("x-app-rate-limit-")
    ) {
      forwarded.set(lower, value);
    }
  }
  return forwarded;
}
