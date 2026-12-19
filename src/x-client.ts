import { ProxyError, forwardedUpstreamHeaders } from "./http";

export type JsonObject = Record<string, unknown>;
export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export interface XWebClientOptions {
  fetch?: FetchLike;
  timeoutMs?: number;
  now?: () => number;
  tokenTtlMs?: number;
}

export interface XWebResult {
  /** Parsed GraphQL response. Its data is normalized by src/transform.ts. */
  body: JsonObject;
  /** Sanitized upstream response headers: rate limits and correlation only. */
  headers: Headers;
  requestId?: string;
}

const X_API_ORIGIN = "https://api.x.com";
const GUEST_ACTIVATE_PATH = "/1.1/guest/activate.json";
const DEFAULT_TIMEOUT_MS = 15_000;
// The web client's guest cookie uses a 9,000-second maximum age. Refresh earlier.
const DEFAULT_TOKEN_TTL_MS = 20 * 60 * 1000;
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
export const X_WEB_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";

/**
 * Bearer embedded in X's public logged-out web bundle (not a developer
 * credential or an account session). X can rotate this value; deployments may
 * override it with the optional X_WEB_BEARER binding without changing code.
 */
export const DEFAULT_WEB_BEARER =
  "AAAAAAAAAAAAAAAAAAAAANRILgAAAAAAnNwIzUejRCOuH5E6I8xnZz4puTs%3D1Zv7ttfk8LF81IUq16cHjhLTvJu4FA33AGWWjCpTnA";

/**
 * Private web GraphQL identifiers observed in X's logged-out web client.
 * These are not official API contracts. If X rotates them, guest requests
 * typically start returning HTTP 404 while these constants remain unchanged.
 */
export const X_WEB_OPERATIONS = Object.freeze({
  userByScreenName: Object.freeze({ id: "KybxDj9RrADIITXlGG8kpw", name: "UserByScreenName" }),
  userOriginalsTimeline: Object.freeze({
    id: "qDyHTrbT1dyt8_1IdmoTdA",
    name: "UserOriginalsTimeline",
  }),
  tweetDetail: Object.freeze({ id: "iWMJEy_rWIJ0kgAUcIY2Og", name: "TweetDetail" }),
});

const PROFILE_FEATURES = Object.freeze({
  hidden_profile_subscriptions_enabled: true,
  profile_label_improvements_pcf_label_in_post_enabled: true,
  responsive_web_profile_redirect_enabled: true,
  rweb_tipjar_consumption_enabled: true,
  verified_phone_label_enabled: false,
  subscriptions_verification_info_is_identity_verified_enabled: true,
  subscriptions_verification_info_verified_since_enabled: true,
  highlights_tweets_tab_ui_enabled: true,
  responsive_web_twitter_article_notes_tab_enabled: true,
  subscriptions_feature_can_gift_premium: true,
  creator_subscriptions_tweet_preview_api_enabled: true,
  responsive_web_graphql_skip_user_profile_image_extensions_enabled: false,
  responsive_web_graphql_timeline_navigation_enabled: true,
});

export const X_WEB_TIMELINE_FEATURES = Object.freeze({
  rweb_tipjar_consumption_enabled: true,
  responsive_web_graphql_exclude_directive_enabled: true,
  verified_phone_label_enabled: false,
  responsive_web_graphql_timeline_navigation_enabled: true,
  responsive_web_graphql_skip_user_profile_image_extensions_enabled: false,
  creator_subscriptions_tweet_preview_api_enabled: true,
  tweetypie_unmention_optimization_enabled: true,
  responsive_web_edit_tweet_api_enabled: true,
  graphql_is_translatable_rweb_tweet_is_translatable_enabled: true,
  view_counts_everywhere_api_enabled: true,
  longform_notetweets_consumption_enabled: true,
  responsive_web_twitter_article_tweet_consumption_enabled: true,
  tweet_awards_web_tipping_enabled: false,
  creator_subscriptions_quote_tweet_preview_enabled: false,
  freedom_of_speech_not_reach_fetch_enabled: true,
  standardized_nudges_misinfo: true,
  tweet_with_visibility_results_prefer_gql_limited_actions_policy_enabled: true,
  longform_notetweets_rich_text_read_enabled: true,
  longform_notetweets_inline_media_enabled: true,
  responsive_web_enhance_cards_enabled: false,
});

/**
 * Provided relay variables required by the logged-out timeline/detail queries.
 * They are capability flags; the guest identity uses the logged-out values.
 */
export const X_WEB_GUEST_RELAY_FLAGS = Object.freeze(
  Object.fromEntries(
    [
      "__relay_internal__pv__xclientsfeaturesappviewerisloggedinrelayprovider",
      "__relay_internal__pv__xclientsfeaturestweetcomponentssupplementaryframeenabledrelayprovider",
      "__relay_internal__pv__replydownvoteenabledrelayprovider",
      "__relay_internal__pv__xclientsfeaturestweetcomponentspostctapostctafetchenabledrelayprovider",
      "__relay_internal__pv__xclientsfeaturestweetcomponentsgrokanalyzepostrelayprovider",
      "__relay_internal__pv__xclientsfeaturestranslationgroktranslatedpostenabledrelayprovider",
      "__relay_internal__pv__xclientsfeaturestranslationnoteautotranslationenabledrelayprovider",
      "__relay_internal__pv__brandpartnerlabelenabledrelayprovider",
      "__relay_internal__pv__brandpartnerreviewenabledrelayprovider",
      "__relay_internal__pv__xclientsfeaturestweetcomponentsmediavideochaptersfetchenabledrelayprovider",
      "__relay_internal__pv__composerv2enabledrelayprovider",
      "__relay_internal__pv__xclientsfeaturestweetliveeventpostcontextliveeventpostcontextenabledrelayprovider",
      "__relay_internal__pv__xclientsfeaturestweetsportspostcontextenabledrelayprovider",
      "__relay_internal__pv__timelineuserbioautotranslationrelayprovider",
    ].map((name) => [name, false]),
  ),
);

/** Headers used for X's web GraphQL transport; no caller headers are forwarded. */
export function xWebHeaders(
  webBearer: string = DEFAULT_WEB_BEARER,
  guestToken?: string,
): Record<string, string> {
  return {
    authorization: `Bearer ${webBearer}`,
    ...(guestToken ? { "x-guest-token": guestToken } : {}),
    "user-agent": X_WEB_USER_AGENT,
    "x-twitter-active-user": "yes",
    "x-twitter-client-language": "en",
    ...(guestToken
      ? { accept: "application/json", referer: "https://x.com/", origin: "https://x.com" }
      : { accept: "*/*" }),
  };
}

const PROFILE_GUEST_FLAGS = Object.freeze({
  __relay_internal__pv__xclientsfeaturesappviewercansendmoneyrelayprovider: false,
  __relay_internal__pv__xclientsfeaturesappviewerisloggedinrelayprovider: false,
});

interface GuestToken {
  value: string;
  expiresAt: number;
}

function asObject(value: unknown): JsonObject | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as JsonObject)
    : undefined;
}

function parseJsonObject(text: string): JsonObject | undefined {
  try {
    return asObject(JSON.parse(text));
  } catch {
    return undefined;
  }
}

function rawSnippet(text: string, parsed: JsonObject | undefined): unknown {
  if (parsed) return parsed;
  return text.length > 0 ? { raw: text.slice(0, 2048) } : undefined;
}

function requestIdOf(headers: Headers): string | undefined {
  return headers.get("x-request-id") || headers.get("x-transaction-id") || undefined;
}

function rateLimited(upstream: unknown, requestId: string | undefined, headers: Headers): ProxyError {
  return new ProxyError(429, "upstream_rate_limited", "X rate-limited an upstream guest request.", {
    upstream,
    requestId,
    headers: forwardedUpstreamHeaders(headers),
  });
}

async function readLimitedText(response: Response): Promise<string> {
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > MAX_RESPONSE_BYTES) {
    throw new ProxyError(502, "upstream_response_too_large", "X's response exceeded the proxy size limit.");
  }
  const buffer = await response.arrayBuffer();
  if (buffer.byteLength > MAX_RESPONSE_BYTES) {
    throw new ProxyError(502, "upstream_response_too_large", "X's response exceeded the proxy size limit.");
  }
  return new TextDecoder("utf-8").decode(buffer);
}

/** Anonymous guest-session client for X's internal web GraphQL transport. */
export class XWebClient {
  private readonly fetchImpl: FetchLike;
  private readonly timeoutMs: number;
  private readonly now: () => number;
  private readonly tokenTtlMs: number;
  private cachedToken?: GuestToken;
  private pendingToken?: Promise<GuestToken>;

  constructor(
    private readonly webBearer: string = DEFAULT_WEB_BEARER,
    options: XWebClientOptions = {},
  ) {
    // Keep default fetch behind a closure: storing the global function itself
    // and later calling it as `this.fetchImpl(...)` fails in workerd with an
    // illegal invocation, while Node's fetch tolerates that receiver.
    this.fetchImpl = options.fetch ?? ((input, init) => fetch(input, init));
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.now = options.now ?? Date.now;
    this.tokenTtlMs = options.tokenTtlMs ?? DEFAULT_TOKEN_TTL_MS;
  }

  /** GET the public profile via X Web's UserByScreenName guest operation. */
  getUserProfile(username: string): Promise<XWebResult> {
    return this.graphql(
      X_WEB_OPERATIONS.userByScreenName,
      { screen_name: username, withSafetyModeUserFields: true, ...PROFILE_GUEST_FLAGS },
      PROFILE_FEATURES,
      { withAuxiliaryUserLabels: true },
    );
  }

  /**
   * GET the posts tab for a handle, excluding visible replies/reposts.
   * This private operation identifies its subject by screen name, not ID.
   */
  getUserOriginals(username: string): Promise<XWebResult> {
    return this.graphql(
      X_WEB_OPERATIONS.userOriginalsTimeline,
      {
        count: 20,
        cursor: null,
        screenName: username,
        sortByMostLiked: false,
        ...X_WEB_GUEST_RELAY_FLAGS,
      },
      X_WEB_TIMELINE_FEATURES,
    );
  }

  /** GET a focal post and the visible replies X includes for a guest. */
  getTweetDetail(id: string): Promise<XWebResult> {
    return this.graphql(
      X_WEB_OPERATIONS.tweetDetail,
      { focalTweetId: id, withFocalTweet: false, ...X_WEB_GUEST_RELAY_FLAGS },
      X_WEB_TIMELINE_FEATURES,
    );
  }

  /** One upstream HTTP call with a strict timeout and bounded response read. */
  private async send(url: URL | string, init: RequestInit): Promise<{ response: Response; text: string }> {
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, this.timeoutMs);
    try {
      const response = await this.fetchImpl(url, { ...init, redirect: "manual", signal: controller.signal });
      const text = await readLimitedText(response);
      return { response, text };
    } catch (error) {
      if (error instanceof ProxyError) throw error;
      if (timedOut) {
        throw new ProxyError(504, "upstream_timeout", "X did not respond before the upstream timeout.");
      }
      throw new ProxyError(502, "upstream_unreachable", "Could not reach X's web endpoint.");
    } finally {
      clearTimeout(timer);
    }
  }

  private async activate(): Promise<string> {
    const { response, text } = await this.send(new URL(GUEST_ACTIVATE_PATH, X_API_ORIGIN), {
      method: "POST",
      headers: xWebHeaders(this.webBearer),
    });
    const parsed = parseJsonObject(text);
    const upstream = rawSnippet(text, parsed);
    const requestId = requestIdOf(response.headers);
    if (!response.ok) {
      if (response.status === 429) throw rateLimited(upstream, requestId, response.headers);
      throw new ProxyError(
        502,
        "guest_session_unavailable",
        `X guest activation failed with HTTP ${response.status}. The embedded web bearer may need updating or guest access may be blocked from this Worker's network.`,
        { upstream, requestId, headers: forwardedUpstreamHeaders(response.headers) },
      );
    }
    const token = typeof parsed?.guest_token === "string" ? parsed.guest_token : "";
    if (!token || !/^[\x21-\x7e]{1,4096}$/.test(token)) {
      throw new ProxyError(502, "upstream_invalid_response", "X guest activation did not return a usable guest token.", {
        requestId,
      });
    }
    return token;
  }

  /**
   * Reuse a token for its short in-isolate lifetime. Concurrent cache misses
   * share one activation request. Cloudflare may run multiple isolates, each
   * with its own independent cache; no guest token is persisted or sent home.
   */
  private async getGuestToken(): Promise<string> {
    if (this.cachedToken && this.now() < this.cachedToken.expiresAt) {
      return this.cachedToken.value;
    }
    if (this.pendingToken) return (await this.pendingToken).value;
    const pending = this.activate().then((value) => ({ value, expiresAt: this.now() + this.tokenTtlMs }));
    this.pendingToken = pending;
    try {
      const fresh = await pending;
      this.cachedToken = fresh;
      return fresh.value;
    } finally {
      if (this.pendingToken === pending) this.pendingToken = undefined;
    }
  }

  private invalidateGuestToken(token: string): void {
    if (this.cachedToken?.value === token) this.cachedToken = undefined;
  }

  private async graphql(
    operation: { id: string; name: string },
    variables: JsonObject,
    features: JsonObject,
    fieldToggles?: JsonObject,
  ): Promise<XWebResult> {
    const target = new URL(`/graphql/${operation.id}/${operation.name}`, X_API_ORIGIN);
    target.searchParams.set("variables", JSON.stringify(variables));
    target.searchParams.set("features", JSON.stringify(features));
    if (fieldToggles) target.searchParams.set("fieldToggles", JSON.stringify(fieldToggles));

    // X invalidates guests by answering 401/403/404 on an otherwise valid query.
    // Refresh once and retry only those responses; never retry rate limits.
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const token = await this.getGuestToken();
      const { response, text } = await this.send(target, {
        method: "GET",
        headers: xWebHeaders(this.webBearer, token),
      });
      const parsed = parseJsonObject(text);
      const requestId = requestIdOf(response.headers);
      const upstream = rawSnippet(text, parsed);
      const headers = forwardedUpstreamHeaders(response.headers);

      if (response.ok) {
        if (!parsed) {
          throw new ProxyError(502, "upstream_invalid_response", "X returned a non-JSON or malformed GraphQL response.", {
            requestId,
            headers,
          });
        }
        return { body: parsed, headers, requestId };
      }

      if (attempt === 0 && (response.status === 401 || response.status === 403 || response.status === 404)) {
        this.invalidateGuestToken(token);
        continue;
      }
      if (response.status === 429) throw rateLimited(upstream, requestId, response.headers);
      if (response.status === 401 || response.status === 403 || response.status === 404) {
        throw new ProxyError(
          502,
          "upstream_endpoint_unavailable",
          `X's guest GraphQL operation "${operation.name}" is unavailable (HTTP ${response.status}). Its query ID may have changed or guest access may be restricted.`,
          { upstream, requestId, headers },
        );
      }
      throw new ProxyError(
        502,
        "upstream_protocol_error",
        `X's guest GraphQL operation "${operation.name}" failed with HTTP ${response.status}.`,
        { upstream, requestId, headers },
      );
    }
    // The loop always returns or throws; this is only for exhaustiveness.
    throw new ProxyError(502, "upstream_unreachable", "Could not complete the X guest request.");
  }
}
