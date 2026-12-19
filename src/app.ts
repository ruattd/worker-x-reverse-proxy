import { isAuthorized } from "./auth";
import { REST_CAPABILITIES } from "./capabilities";
import type { Env } from "./env";
import { ProxyError, errorResponse, jsonResponse } from "./http";
import {
  normalizeTweetDetail,
  normalizeUserProfile,
  normalizeUserTweets,
} from "./transform";
import {
  decodePathPart,
  validateQuery,
  validateTweetId,
  validateUsername,
} from "./validation";
import { DEFAULT_WEB_BEARER, XWebClient, type XWebClientOptions } from "./x-client";

export interface AppOptions extends XWebClientOptions {}

type SupportedOperation = "getUser" | "getUserTweets" | "getTweet" | "getTweetReplies";

const SUPPORTED_ROUTES: ReadonlyArray<{
  pattern: RegExp;
  operation: SupportedOperation;
  parameter: "username" | "id";
}> = [
  { pattern: /^\/v1\/users\/(?<username>[^/]+)\/tweets$/, operation: "getUserTweets", parameter: "username" },
  { pattern: /^\/v1\/users\/(?<username>[^/]+)$/, operation: "getUser", parameter: "username" },
  { pattern: /^\/v1\/tweets\/(?<id>[^/]+)\/replies$/, operation: "getTweetReplies", parameter: "id" },
  { pattern: /^\/v1\/tweets\/(?<id>[^/]+)$/, operation: "getTweet", parameter: "id" },
];

/** Explicitly declared but unsupported guest capabilities, with helpful 501s. */
const UNAVAILABLE_ROUTES: ReadonlyArray<{ pattern: RegExp; capability: string }> = [
  { pattern: /^\/v1\/users\/[^/]+\/likes$/, capability: "likes" },
  { pattern: /^\/v1\/users\/[^/]+\/followers$/, capability: "followers" },
  { pattern: /^\/v1\/users\/[^/]+\/following$/, capability: "following" },
  { pattern: /^\/v1\/users\/[^/]+\/replies$/, capability: "replies_timeline" },
  { pattern: /^\/v1\/search\/tweets$/, capability: "search" },
];

function methodNotAllowed(): ProxyError {
  return new ProxyError(405, "method_not_allowed", "This endpoint only supports GET.", {
    headers: { Allow: "GET" },
  });
}

function notFound(): ProxyError {
  return new ProxyError(404, "not_found", "No API route matches this request.");
}

export function createApp(options: AppOptions = {}) {
  let cachedClient: XWebClient | undefined;
  let cachedBearer: string | undefined;
  // Keep the guest token cache across requests handled by this isolate.
  const getClient = (bearer: string): XWebClient => {
    if (!cachedClient || cachedBearer !== bearer) {
      cachedClient = new XWebClient(bearer, options);
      cachedBearer = bearer;
    }
    return cachedClient;
  };

  return {
    async fetch(request: Request, env: Env): Promise<Response> {
      try {
        const url = new URL(request.url);
        const path = url.pathname.length > 1 ? url.pathname.replace(/\/+$/, "") : url.pathname;

        // Liveness and capability discovery never expose credentials or guest tokens.
        if (path === "/" || path === "/healthz" || path === "/v1/capabilities") {
          if (request.method !== "GET") throw methodNotAllowed();
          if (path === "/") {
            return jsonResponse({
              service: "worker-x-reverse-proxy",
              version: "0.2.0",
              health: "/healthz",
              capabilities: "/v1/capabilities",
            });
          }
          if (path === "/healthz") return jsonResponse({ status: "ok" });
          return jsonResponse({
            data: {
              source: "x-web-guest",
              note: "内部访客接口并非官方契约；available 表示当前已实现并经实测可用，可能随 X 改版失效。",
              endpoints: REST_CAPABILITIES,
            },
          });
        }

        const isApiPath = path.startsWith("/v1/");
        if (!isApiPath) throw notFound();
        if (request.method !== "GET") throw methodNotAllowed();

        // Optional defense in depth: configure API_KEY when exposing the Worker.
        // X guest tokens and the embedded web bearer are never caller-supplied.
        const apiKey = env.API_KEY?.trim();
        if (apiKey && !(await isAuthorized(request.headers.get("authorization"), apiKey))) {
          throw new ProxyError(401, "unauthorized", "Provide the Worker API key as: Authorization: Bearer <API_KEY>.", {
            headers: { "WWW-Authenticate": 'Bearer realm="x-proxy"' },
          });
        }

        for (const { pattern, capability } of UNAVAILABLE_ROUTES) {
          if (pattern.test(path)) {
            const declared = REST_CAPABILITIES.find((item) => item.id === capability);
            if (!declared) throw new Error(`Missing capability declaration: ${capability}`);
            throw new ProxyError(501, "capability_unavailable", `${declared.note} ${declared.method} ${declared.path} is not implemented.`, {
              capability,
            });
          }
        }

        let operation: SupportedOperation | undefined;
        let parameter: "username" | "id" | undefined;
        let rawParameter: string | undefined;
        for (const route of SUPPORTED_ROUTES) {
          const match = route.pattern.exec(path);
          if (!match?.groups) continue;
          operation = route.operation;
          parameter = route.parameter;
          rawParameter = match.groups[parameter];
          break;
        }
        if (!operation || !parameter || rawParameter === undefined) throw notFound();

        // Validate the complete request locally before activating/calling X.
        const decoded = decodePathPart(rawParameter, parameter);
        const username = parameter === "username" ? validateUsername(decoded) : undefined;
        const tweetId = parameter === "id" ? validateTweetId(decoded) : undefined;
        const query = validateQuery(operation, url.searchParams);
        const bearer = env.X_WEB_BEARER?.trim() || DEFAULT_WEB_BEARER;
        const client = getClient(bearer);

        if (operation === "getUser" && username) {
          const upstream = await client.getUserProfile(username);
          return jsonResponse({ data: normalizeUserProfile(upstream.body, upstream.requestId) }, 200, upstream.headers);
        }
        if (operation === "getUserTweets" && username) {
          // The upstream guest page has no usable cursor and commonly ignores
          // arbitrary higher counts; limit is applied to what X returned.
          const upstream = await client.getUserOriginals(username);
          const page = normalizeUserTweets(upstream.body, query.limit ?? null, upstream.requestId);
          return jsonResponse({ data: page.tweets, meta: page.meta }, 200, upstream.headers);
        }
        if ((operation === "getTweet" || operation === "getTweetReplies") && tweetId) {
          const upstream = await client.getTweetDetail(tweetId);
          const thread = normalizeTweetDetail(upstream.body, tweetId, upstream.requestId);
          if (operation === "getTweet") return jsonResponse({ data: thread.tweet }, 200, upstream.headers);
          return jsonResponse({
            data: thread.replies,
            meta: {
              result_count: thread.replies.length,
              focal_tweet_id: thread.tweet.id,
              complete_history: false,
            },
          }, 200, upstream.headers);
        }
        throw new Error("Validated route did not dispatch to an operation.");
      } catch (error) {
        if (error instanceof ProxyError) return errorResponse(error);
        // Never log request credentials, guest tokens, cookies, or full bodies.
        console.error("Unhandled Worker error:", error instanceof Error ? error.message : "Unknown error");
        return errorResponse(new ProxyError(500, "internal_error", "An unexpected internal error occurred."));
      }
    },
  };
}
