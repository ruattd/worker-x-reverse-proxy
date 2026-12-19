import { describe, expect, it } from "vitest";
import { createApp } from "../src/app";
import type { Env } from "../src/env";
import { DEFAULT_WEB_BEARER, X_WEB_OPERATIONS, XWebClient } from "../src/x-client";
import { guestActivation, jsonResponse, scriptedFetch } from "./helpers/fake-x";
import { detailPayload, profilePayload, quotedTweet, rawTweet, replyModule, replyTweet, timelineItem, timelinePayload, tweetA } from "./helpers/graphql-fixtures";

const origin = "https://worker.test";
const env: Env = {};

async function json(response: Response): Promise<any> {
  expect(response.headers.get("content-type")).toContain("application/json");
  return response.json();
}

function request(path: string, init?: RequestInit): Request {
  return new Request(origin + path, init);
}

describe("public routes", () => {
  it("serves service info and health without activating a guest session", async () => {
    const fake = scriptedFetch(() => { throw new Error("must not call X"); });
    const app = createApp({ fetch: fake.impl });
    for (const path of ["/", "/healthz"]) {
      const response = await app.fetch(request(path), env);
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe("no-store");
      const body = await json(response);
      expect(path === "/" ? body.health : body.status).toBe(path === "/" ? "/healthz" : "ok");
    }
    expect(fake.impl).not.toHaveBeenCalled();
  });

  it("publishes a machine-readable capability matrix including unavailable routes", async () => {
    const app = createApp({ fetch: scriptedFetch(() => { throw new Error("must not call X"); }).impl });
    const response = await app.fetch(request("/v1/capabilities"), env);
    expect(response.status).toBe(200);
    const { data } = await json(response);
    expect(data.source).toBe("x-web-guest");
    const byId = Object.fromEntries(data.endpoints.map((item: any) => [item.id, item]));
    for (const id of ["user_profile", "user_tweets", "tweet", "tweet_replies"]) expect(byId[id].status).toBe("available");
    for (const id of ["likes", "followers", "following", "replies_timeline", "search"]) expect(byId[id].status).toBe("unavailable");
    expect(byId.likes.method).toBe("GET");
    expect(byId.likes.path).toBe("/v1/users/:username/likes");
  });

  it("rejects unsupported methods, unknown paths and malformed URLs with JSON errors", async () => {
    const app = createApp({ fetch: scriptedFetch(() => { throw new Error("must not call X"); }).impl });
    const post = await app.fetch(request("/v1/users/XDevelopers", { method: "POST" }), env);
    expect(post.status).toBe(405);
    expect(post.headers.get("allow")).toBe("GET");
    expect((await json(post)).error.code).toBe("method_not_allowed");
    for (const path of ["/v1/users/%E0%A4%A", "/v1/tweets/%ZZ", "/v1/unknown", "/v2/users/XDevelopers"]) {
      const response = await app.fetch(request(path), env);
      expect(response.status, path).toBe(path === "/v1/unknown" || path === "/v2/users/XDevelopers" ? 404 : 400);
      expect((await json(response)).error.message).toBeTruthy();
    }
  });

  it("returns a clear 501 for each explicitly unavailable guest route without calling X", async () => {
    const fake = scriptedFetch(() => { throw new Error("must not call X"); });
    const app = createApp({ fetch: fake.impl });
    const cases: Array<[string, string]> = [
      ["/v1/users/XDevelopers/likes", "likes"],
      ["/v1/users/XDevelopers/followers", "followers"],
      ["/v1/users/XDevelopers/following", "following"],
      ["/v1/users/XDevelopers/replies", "replies_timeline"],
      ["/v1/search/tweets", "search"],
    ];
    for (const [path, capability] of cases) {
      const response = await app.fetch(request(path), env);
      expect(response.status, path).toBe(501);
      const body = await json(response);
      expect(body.error.code).toBe("capability_unavailable");
      expect(body.error.capability).toBe(capability);
      expect(body.error.message).toContain("not implemented");
    }
    expect(fake.impl).not.toHaveBeenCalled();
  });
});

describe("optional client API key", () => {
  it("fails closed with 401 before calling X when configured and missing or wrong", async () => {
    const fake = scriptedFetch(() => { throw new Error("must not call X"); });
    const app = createApp({ fetch: fake.impl });
    for (const authorization of [undefined, "Bearer wrong", "Basic dXNlcjpwYXNz", "Bearer", "Bearer key extra"]) {
      const headers: Record<string, string> = authorization ? { authorization } : {};
      const response = await app.fetch(request("/v1/tweets/100", { headers }), { API_KEY: "secret" });
      expect(response.status).toBe(401);
      expect(response.headers.get("www-authenticate")).toContain("Bearer");
      expect((await json(response)).error.code).toBe("unauthorized");
    }
    expect(fake.impl).not.toHaveBeenCalled();
  });

  it("requires the Worker key even for declared unavailable API routes", async () => {
    const app = createApp({ fetch: scriptedFetch(() => { throw new Error("must not call X"); }).impl });
    expect((await app.fetch(request("/v1/users/XDevelopers/likes"), { API_KEY: "secret" })).status).toBe(401);
    expect((await app.fetch(request("/v1/capabilities"), { API_KEY: "secret" })).status).toBe(200);
  });

  it("accepts the configured key and never forwards it to X", async () => {
    const fake = scriptedFetch((call) => call.url.pathname.endsWith("/activate.json")
      ? guestActivation()
      : jsonResponse({ body: profilePayload() }));
    const app = createApp({ fetch: fake.impl });
    const response = await app.fetch(request("/v1/users/XDevelopers", {
      headers: { authorization: "Bearer secret", cookie: "auth_token=caller-session", "x-guest-token": "forged" },
    }), { API_KEY: "secret", X_WEB_BEARER: "custom-web-bearer" });
    expect(response.status).toBe(200);
    expect(fake.calls).toHaveLength(2);
    for (const call of fake.calls) {
      expect(call.headers.get("authorization")).toBe("Bearer custom-web-bearer");
      expect(call.headers.get("authorization")).not.toContain("secret");
      expect(call.headers.get("cookie")).toBeNull();
      expect(call.headers.get("x-guest-token")).not.toBe("forged");
    }
  });
});

describe("guest transport", () => {
  it("uses default fetch as a global without binding it to the client instance", async () => {
    // Regression: workerd's fetch rejects `this.fetchImpl(...)` when fetchImpl
    // was stored as the bare global; Node's fetch is lenient so only a receiver
    // assertion here (plus a real workerd smoke) catches it.
    const original = globalThis.fetch;
    const receivers: unknown[] = [];
    globalThis.fetch = function (this: unknown, input: string | URL | Request) {
      receivers.push(this);
      if (String(input).endsWith("/activate.json")) return Promise.resolve(guestActivation("wrapped-default-token"));
      return Promise.resolve(jsonResponse({ body: profilePayload() }));
    } as typeof fetch;
    try {
      const client = new XWebClient();
      const result = await client.getUserProfile("XDevelopers");
      expect(result.body.data).toBeTruthy();
      expect(receivers).toHaveLength(2);
      for (const receiver of receivers) expect(receiver).not.toBe(client);
    } finally {
      globalThis.fetch = original;
    }
  });

  it("uses a fixed X origin, GET GraphQL, private operation IDs, and no caller headers", async () => {
    const fake = scriptedFetch((call) => call.url.pathname.endsWith("/activate.json")
      ? guestActivation("guest-token-1")
      : jsonResponse({ body: profilePayload(), headers: { "x-rate-limit-remaining": "12", "set-cookie": "private=1", "x-custom": "drop" } }));
    const app = createApp({ fetch: fake.impl });
    const response = await app.fetch(request("/v1/users/XDevelopers", {
      headers: { authorization: "Bearer attacker", "x-twitter-auth-type": "OAuth2Session", "x-csrf-token": "none" },
    }), env);
    expect(response.status).toBe(200);
    expect(fake.calls).toHaveLength(2);
    const [activation, graph] = fake.calls;
    expect(activation!.url.href).toBe("https://api.x.com/1.1/guest/activate.json");
    expect(activation!.method).toBe("POST");
    expect(activation!.redirect).toBe("manual");
    expect(activation!.headers.get("authorization")).toBe(`Bearer ${DEFAULT_WEB_BEARER}`);
    expect(activation!.headers.get("x-guest-token")).toBeNull();
    expect(activation!.headers.get("cookie")).toBeNull();
    expect(activation!.headers.get("x-twitter-auth-type")).toBeNull();
    expect(graph!.url.origin).toBe("https://api.x.com");
    expect(graph!.url.pathname).toBe(`/graphql/${X_WEB_OPERATIONS.userByScreenName.id}/UserByScreenName`);
    expect(graph!.method).toBe("GET");
    expect(graph!.redirect).toBe("manual");
    expect(graph!.headers.get("x-guest-token")).toBe("guest-token-1");
    expect(graph!.headers.get("authorization")).toBe(`Bearer ${DEFAULT_WEB_BEARER}`);
    expect(graph!.headers.get("x-twitter-auth-type")).toBeNull();
    expect(graph!.headers.get("x-csrf-token")).toBeNull();
    const variables = JSON.parse(graph!.url.searchParams.get("variables")!);
    expect(variables).toMatchObject({ screen_name: "XDevelopers", withSafetyModeUserFields: true });
    expect(JSON.parse(graph!.url.searchParams.get("features")!)).toHaveProperty("hidden_profile_subscriptions_enabled", true);
    expect(JSON.parse(graph!.url.searchParams.get("fieldToggles")!)).toEqual({ withAuxiliaryUserLabels: true });
    expect(response.headers.get("x-rate-limit-remaining")).toBe("12");
    expect(response.headers.get("set-cookie")).toBeNull();
    expect(response.headers.get("x-custom")).toBeNull();
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
  });

  it("normalizes the profile REST response and never returns guest tokens", async () => {
    const fake = scriptedFetch((call) => call.url.pathname.endsWith("/activate.json")
      ? guestActivation("do-not-leak-this-guest-token")
      : jsonResponse({ body: profilePayload() }));
    const app = createApp({ fetch: fake.impl });
    const response = await app.fetch(request("/v1/users/XDevelopers/"), env);
    expect(response.status).toBe(200);
    const text = await response.text();
    expect(text).not.toContain("do-not-leak-this-guest-token");
    expect(JSON.parse(text)).toEqual({
      data: {
        id: "2244994945", username: "XDevelopers", name: "Developers", bio: "The voice of X & developers",
        location: "Earth", url: "https://docs.x.com/?a=1&b=2",
        profile_image_url: "https://pbs.twimg.com/profile_images/1/normal.jpg",
        banner_url: "https://pbs.twimg.com/profile_banners/1/2", created_at: "2013-12-14T04:35:55.000Z",
        verified: true, verified_type: "Business", protected: false,
        public_metrics: { followers_count: 42, following_count: 7, post_count: 321, media_post_count: 21, likes_given_count: 99 },
      },
    });
  });

  it("caches a guest token, shares concurrent activation, and refreshes it after TTL", async () => {
    let now = 0;
    let activations = 0;
    let guestCalls = 0;
    const fake = scriptedFetch(async (call) => {
      if (call.url.pathname === "/1.1/guest/activate.json") {
        activations += 1;
        await Promise.resolve();
        return guestActivation(`token-${activations}`);
      }
      guestCalls += 1;
      return jsonResponse({ body: call.url.pathname.endsWith("/TweetDetail") ? detailPayload() : profilePayload() });
    });
    const app = createApp({ fetch: fake.impl, now: () => now, tokenTtlMs: 1000 });
    const both = await Promise.all([app.fetch(request("/v1/users/XDevelopers"), env), app.fetch(request("/v1/users/jack"), env)]);
    expect(both.map((response) => response.status)).toEqual([200, 200]);
    expect(activations).toBe(1);
    expect(fake.calls.filter((call) => call.method === "GET").map((call) => call.headers.get("x-guest-token"))).toEqual(["token-1", "token-1"]);
    const detail = await app.fetch(request("/v1/tweets/100"), env);
    expect(detail.status).toBe(200);
    now = 999;
    expect((await app.fetch(request("/v1/users/XDevelopers"), env)).status).toBe(200);
    expect(activations).toBe(1);
    now = 1000;
    expect((await app.fetch(request("/v1/users/XDevelopers"), env)).status).toBe(200);
    expect(activations).toBe(2);
    expect(guestCalls).toBeGreaterThanOrEqual(4);
    expect(fake.calls.at(-1)?.headers.get("x-guest-token")).toBe("token-2");
  });

  it("refreshes once on an invalidated guest and retries the same operation", async () => {
    let tokenVersion = 0;
    let graphAttempts = 0;
    const fake = scriptedFetch((call) => {
      if (call.url.pathname === "/1.1/guest/activate.json") return guestActivation(`fresh-${++tokenVersion}`);
      graphAttempts += 1;
      return call.headers.get("x-guest-token") === "fresh-2"
        ? jsonResponse({ body: profilePayload() })
        : jsonResponse({ status: 404, rawBody: "" });
    });
    const app = createApp({ fetch: fake.impl });
    expect((await app.fetch(request("/v1/users/XDevelopers"), env)).status).toBe(200);
    expect(tokenVersion).toBe(2);
    expect(graphAttempts).toBe(2);
    const retried = fake.calls.at(-1)!;
    expect(retried.url.pathname).toContain("/UserByScreenName");
    expect(retried.url.searchParams.get("variables")).toContain("XDevelopers");
    expect((await app.fetch(request("/v1/users/jack"), env)).status).toBe(200);
    expect(tokenVersion).toBe(2);
  });

  it.each([401, 403, 404])("does not loop indefinitely when a query remains HTTP %i after refresh", async (status) => {
    const fake = scriptedFetch((call) => call.url.pathname === "/1.1/guest/activate.json"
      ? guestActivation(`token-${fake.calls.length}`)
      : jsonResponse({ status, rawBody: "unavailable", headers: { "x-transaction-id": "tx-unavailable" } }));
    const app = createApp({ fetch: fake.impl });
    const response = await app.fetch(request("/v1/users/XDevelopers"), env);
    expect(response.status).toBe(502);
    expect(fake.calls).toHaveLength(4);
    const body = await response.json() as any;
    expect(body.error.code).toBe("upstream_endpoint_unavailable");
    expect(body.error.message).toContain("UserByScreenName");
    expect(body.error.request_id).toBe("tx-unavailable");
  });

  it("surfaces activation failures as 502 without retrying them as GraphQL", async () => {
    const fake = scriptedFetch(() => jsonResponse({ status: 403, body: { code: 200, message: "Forbidden." }, headers: { "x-request-id": "req-403" } }));
    const app = createApp({ fetch: fake.impl });
    const response = await app.fetch(request("/v1/users/XDevelopers"), env);
    expect(response.status).toBe(502);
    expect(fake.calls).toHaveLength(1);
    const body = await response.json() as any;
    expect(body.error.code).toBe("guest_session_unavailable");
    expect(body.error.request_id).toBe("req-403");
    expect(body.error.upstream).toEqual({ code: 200, message: "Forbidden." });
    expect(JSON.stringify(body)).not.toContain("guest_token");
  });

  it("surfaces upstream rate limits verbatim without retrying or exposing tokens", async () => {
    let graphAttempts = 0;
    const fake = scriptedFetch((call) => {
      if (call.url.pathname === "/1.1/guest/activate.json") return guestActivation("secret-guest-value");
      graphAttempts += 1;
      return jsonResponse({ status: 429, body: { errors: [{ message: "Rate limit exceeded" }] }, headers: { "retry-after": "120", "x-rate-limit-remaining": "0", "x-transaction-id": "tx-1", "set-cookie": "private=x" } });
    });
    const app = createApp({ fetch: fake.impl });
    const response = await app.fetch(request("/v1/users/XDevelopers"), env);
    expect(response.status).toBe(429);
    expect(graphAttempts).toBe(1);
    expect(response.headers.get("retry-after")).toBe("120");
    expect(response.headers.get("x-rate-limit-remaining")).toBe("0");
    expect(response.headers.get("x-transaction-id")).toBe("tx-1");
    expect(response.headers.get("set-cookie")).toBeNull();
    const text = await response.text();
    expect(text).not.toContain("secret-guest-value");
    expect(JSON.parse(text).error).toMatchObject({ code: "upstream_rate_limited", status: 429, request_id: "tx-1" });
  });

  it("maps other upstream statuses and malformed or oversized bodies safely", async () => {
    let responseToReturn: () => Response = () => jsonResponse({ status: 500, rawBody: "<html>error</html>", headers: { "content-type": "text/html", "x-request-id": "req-500" } });
    const fake = scriptedFetch(async (call) => {
      if (call.url.pathname === "/1.1/guest/activate.json") return guestActivation();
      return responseToReturn();
    });
    const app = createApp({ fetch: fake.impl });
    let response = await app.fetch(request("/v1/users/XDevelopers"), env);
    expect(response.status).toBe(502);
    expect((await response.json() as any).error).toMatchObject({ code: "upstream_protocol_error", request_id: "req-500", upstream: { raw: "<html>error</html>" } });
    responseToReturn = () => jsonResponse({ status: 302, rawBody: "", headers: { location: "https://evil.example/steal" } });
    response = await app.fetch(request("/v1/users/XDevelopers"), env);
    expect(response.status).toBe(502);
    expect(response.headers.get("location")).toBeNull();
    expect(fake.calls.at(-1)?.url.origin).toBe("https://api.x.com");
    responseToReturn = () => jsonResponse({ rawBody: "not json", headers: { "content-type": "text/plain" } });
    response = await app.fetch(request("/v1/users/XDevelopers"), env);
    expect(response.status).toBe(502);
    expect((await response.json() as any).error.code).toBe("upstream_invalid_response");
    responseToReturn = () => jsonResponse({ rawBody: JSON.stringify({ data: { user: { result: { nope: true } } } }) });
    response = await app.fetch(request("/v1/users/XDevelopers"), env);
    expect(response.status).toBe(502);
    expect((await response.json() as any).error.code).toBe("upstream_invalid_response");
    responseToReturn = () => jsonResponse({ rawBody: "null" });
    expect((await app.fetch(request("/v1/users/XDevelopers"), env)).status).toBe(502);
    responseToReturn = () => jsonResponse({ rawBody: '{"data":{"ok":true}}', headers: { "content-length": String(4 * 1024 * 1024 + 1) } });
    response = await app.fetch(request("/v1/users/XDevelopers"), env);
    expect(response.status).toBe(502);
    expect((await response.json() as any).error.code).toBe("upstream_response_too_large");
  });

  it("returns 504 when the upstream times out and 502 for a network error", async () => {
    let signal: AbortSignal | undefined;
    const fake = scriptedFetch((call) => {
      if (call.url.pathname === "/1.1/guest/activate.json") return guestActivation();
      return Promise.reject(Object.assign(new Error("connection refused"), { code: "ECONNREFUSED" }));
    });
    const app = createApp({ fetch: fake.impl });
    const network = await app.fetch(request("/v1/users/XDevelopers"), env);
    expect(network.status).toBe(502);
    expect((await network.json() as any).error.code).toBe("upstream_unreachable");

    // The production fetch receives RequestInit.signal; capture it on a fresh fake.
    const aborting = createApp({
      timeoutMs: 10,
      fetch: async (input, init) => {
        if (new URL(String(input)).pathname.endsWith("/activate.json")) return guestActivation();
        signal = init?.signal ?? undefined;
        return new Promise<Response>((_resolve, reject) => {
          signal!.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })));
        });
      },
    });
    const timeout = await aborting.fetch(request("/v1/users/XDevelopers"), env);
    expect(timeout.status).toBe(504);
    expect(signal?.aborted).toBe(true);
    expect((await timeout.json() as any).error.code).toBe("upstream_timeout");
  });

  it("handles a non-AbortError network throw and malformed guest activation response", async () => {
    const networkApp = createApp({ fetch: async (input) => {
      if (new URL(String(input)).pathname.endsWith("/activate.json")) return guestActivation();
      throw new TypeError("socket error");
    } });
    const r = await networkApp.fetch(request("/v1/users/XDevelopers"), env);
    expect(r.status).toBe(502);
    expect((await r.json() as any).error.code).toBe("upstream_unreachable");
    const badActivation = createApp({ fetch: async () => jsonResponse({ body: { no: "token" } }) });
    const a = await badActivation.fetch(request("/v1/users/XDevelopers"), env);
    expect(a.status).toBe(502);
    expect((await a.json() as any).error.code).toBe("upstream_invalid_response");
    const badProtocol = createApp({ fetch: async (input) => new URL(String(input)).pathname.endsWith("/activate.json")
      ? guestActivation()
      : jsonResponse({ status: 503, body: { message: "unavailable" } }) });
    const p = await badProtocol.fetch(request("/v1/users/XDevelopers"), env);
    expect(p.status).toBe(502);
    expect((await p.json() as any).error.code).toBe("upstream_protocol_error");
  });
});

describe("local validation", () => {
  it.each([
    ["/v1/users/alice%20bob", "invalid_path", "username"],
    ["/v1/users/alice.bob", "invalid_path", "username"],
    ["/v1/users/@alice", "invalid_path", "username"],
    ["/v1/users/" + "a".repeat(21), "invalid_path", "username"],
    ["/v1/tweets/abc", "invalid_path", "id"],
    ["/v1/tweets/0", "invalid_path", "id"],
    ["/v1/tweets/001", "invalid_path", "id"],
    ["/v1/tweets/9223372036854775808", "invalid_path", "id"],
    ["/v1/users/alice/tweets?cursor=abc", "invalid_query", "cursor"],
    ["/v1/users/alice/tweets?limit=0", "invalid_query", "limit"],
    ["/v1/users/alice/tweets?limit=101", "invalid_query", "limit"],
    ["/v1/users/alice/tweets?limit=01", "invalid_query", "limit"],
    ["/v1/users/alice/tweets?limit=2&limit=3", "invalid_query", "limit"],
    ["/v1/users/alice/tweets?limit=", "invalid_query", "limit"],
    ["/v1/users/alice?limit=2", "invalid_query", "limit"],
    ["/v1/tweets/100?limit=2", "invalid_query", "limit"],
    ["/v1/tweets/100/replies?limit=2", "invalid_query", "limit"],
    ["/v1/tweets/100?foo=bar", "invalid_query", "foo"],
  ])("rejects %s locally without calling X", async (path, code, parameter) => {
    const fake = scriptedFetch(() => { throw new Error("must not call X"); });
    const response = await createApp({ fetch: fake.impl }).fetch(request(path), env);
    expect(response.status).toBe(400);
    const body = await response.json() as any;
    expect(body.error.code).toBe(code);
    expect(body.error.parameter).toBe(parameter);
    expect(fake.impl).not.toHaveBeenCalled();
  });

  it("accepts the max signed 64-bit ID and underscores/digits in usernames", async () => {
    const fake = scriptedFetch((call) => {
      if (call.url.pathname === "/1.1/guest/activate.json") return guestActivation();
      const variables = JSON.parse(call.url.searchParams.get("variables") ?? "{}");
      if (typeof variables.focalTweetId === "string") {
        return jsonResponse({ body: detailPayload([timelineItem(rawTweet({ rest_id: variables.focalTweetId }), `tweet-${variables.focalTweetId}`)]) });
      }
      return jsonResponse({ body: profilePayload() });
    });
    const app = createApp({ fetch: fake.impl });
    expect((await app.fetch(request("/v1/users/User_12345"), env)).status).toBe(200);
    expect((await app.fetch(request("/v1/tweets/9223372036854775807"), env)).status).toBe(200);
  });
});

describe("REST endpoints and transforms", () => {
  it("uses the originals-only query and applies limit only to returned items", async () => {
    const pinned = rawTweet({ rest_id: "900", details: { full_text: "Pinned", created_at_ms: 1700000000000, hashtag_entities: [], cashtag_entities: [] } });
    const entries = [timelineItem(pinned, "tweet-900"), timelineItem(rawTweet(), "tweet-100"), timelineItem(rawTweet({ rest_id: "101", details: { full_text: "Second", created_at_ms: 1765000001000 } }), "tweet-101")];
    const payload = timelinePayload([{ __typename: "TimelinePinEntry", entry: entries[0] }, { __typename: "TimelineAddEntries", entries }]);
    const fake = scriptedFetch((call) => call.url.pathname === "/1.1/guest/activate.json" ? guestActivation() : jsonResponse({ body: payload }));
    const app = createApp({ fetch: fake.impl });
    const response = await app.fetch(request("/v1/users/alice/tweets?limit=2"), env);
    expect(response.status).toBe(200);
    const body = await response.json() as any;
    expect(body.data.map((t: any) => [t.id, t.is_pinned])).toEqual([["900", true], ["100", false]]);
    expect(body.meta).toEqual({ result_count: 2, requested_limit: 2, pinned_count: 1, complete_history: false });
    const graph = fake.calls.at(-1)!;
    expect(graph.url.pathname).toBe(`/graphql/${X_WEB_OPERATIONS.userOriginalsTimeline.id}/UserOriginalsTimeline`);
    const vars = JSON.parse(graph.url.searchParams.get("variables")!);
    expect(vars.screenName).toBe("alice");
    expect(vars).toMatchObject({ count: 20, cursor: null, sortByMostLiked: false, __relay_internal__pv__xclientsfeaturesappviewerisloggedinrelayprovider: false });
    expect(Object.keys(vars).every((key) => key.startsWith("__relay_internal__pv__") || key === "screenName" || key === "count" || key === "cursor" || key === "sortByMostLiked")).toBe(true);
  });

  it("normalizes note text, quoted posts, replies, links, media, and sanitized metrics", async () => {
    const media = [
      { id_str: "m1", type: "video", media_url_https: "https://pbs.twimg.com/thumb.jpg", ext_alt_text: "Alt &amp; more", original_info: { width: 1280, height: 720 }, video_info: { duration_millis: 30016, variants: [{ content_type: "application/x-mpegURL", url: "https://video.twimg.com/a.m3u8" }, { bitrate: 832000, content_type: "video/mp4", url: "https://video.twimg.com/a.mp4" }] } },
      { id_str: "m2", type: "photo", media_url_https: "https://pbs.twimg.com/photo.jpg", original_info: { width: 800, height: 600 } },
    ];
    const raw = rawTweet({
      rest_id: "500",
      details: { full_text: "truncated body", created_at_ms: 1765000200000, hashtag_entities: [{ text: "#tag" }], cashtag_entities: [{ text: "$X" }] },
      note_tweet: { note_tweet_results: { result: { text: "Full note &lt;text&gt; with &amp;amp; literal" } } },
      media_entities2: media,
      quoted_tweet_results: { result: quotedTweet },
      url_entities: [{ url: "https://t.co/x", expanded_url: "https://example.com/?a=1&amp;b=2", display_url: "example.com/..." }],
      mention_entities: [{ id_str: "22", screen_name: "someone" }],
      views: { count: "not-a-number" },
      counts: { favorite_count: 1, reply_count: 2, retweet_count: 3, quote_count: 4, bookmark_count: 5 },
    });
    const fake = scriptedFetch((call) => call.url.pathname === "/1.1/guest/activate.json" ? guestActivation() : jsonResponse({ body: detailPayload([timelineItem(raw, "tweet-500")]) }));
    const response = await createApp({ fetch: fake.impl }).fetch(request("/v1/tweets/500"), env);
    expect(response.status).toBe(200);
    const tweet = (await response.json() as any).data;
    expect(tweet).toMatchObject({ id: "500", text: "Full note <text> with &amp; literal", is_pinned: false, created_at: new Date(1765000200000).toISOString(), permalink: "https://x.com/alice/status/500" });
    expect(tweet.author).toEqual({ id: "10", username: "alice", name: "Alice", profile_image_url: "https://pbs.twimg.com/profile_images/10/normal.jpg" });
    expect(tweet.quoted_tweet).toMatchObject({ id: "300", text: "The full note & its detail", permalink: "https://x.com/alice/status/300", quoted_tweet: null });
    expect(tweet.metrics).toEqual({ like_count: 1, reply_count: 2, repost_count: 3, quote_count: 4, bookmark_count: 5, view_count: null });
    expect(tweet.entities.urls).toEqual([{ url: "https://t.co/x", expanded_url: "https://example.com/?a=1&b=2", display_url: "example.com/..." }]);
    expect(tweet.entities.mentions).toEqual([{ id: "22", username: "someone" }]);
    expect(tweet.entities.hashtags).toEqual([{ tag: "#tag" }]);
    expect(tweet.entities.cashtags).toEqual([{ tag: "$X" }]);
    expect(tweet.media[0]).toMatchObject({ id: "m1", type: "video", alt_text: "Alt & more", width: 1280, height: 720, duration_ms: 30016 });
    expect(tweet.media[0].variants).toHaveLength(2);
    expect(tweet.media[1]).toMatchObject({ id: "m2", type: "photo", duration_ms: null, variants: [] });
    // Verify exact path and variables of the detail call, no extras passed through.
    const graph = fake.calls.at(-1)!;
    expect(graph.url.pathname).toBe(`/graphql/${X_WEB_OPERATIONS.tweetDetail.id}/TweetDetail`);
    expect(JSON.parse(graph.url.searchParams.get("variables")!)).toMatchObject({ focalTweetId: "500", withFocalTweet: false });
  });

  it("extracts focal tweet and only visible replies from detail modules", async () => {
    const focal = rawTweet();
    const quotedModule = replyModule(quotedTweet, "conv-quoted");
    const reply = replyTweet;
    const payload = detailPayload([
      timelineItem(focal, "tweet-100"),
      quotedModule,
      replyModule(reply, "conv-1"),
      { entry_id: "cursor", content: { __typename: "TimelineTimelineCursor", cursorType: "Bottom", value: "ignored" } },
    ]);
    const fake = scriptedFetch((call) => call.url.pathname === "/1.1/guest/activate.json" ? guestActivation() : jsonResponse({ body: payload }));
    const app = createApp({ fetch: fake.impl });
    const focalResponse = await app.fetch(request("/v1/tweets/100"), env);
    expect(focalResponse.status).toBe(200);
    expect((await focalResponse.json() as any).data.id).toBe("100");
    const repliesResponse = await app.fetch(request("/v1/tweets/100/replies"), env);
    expect(repliesResponse.status).toBe(200);
    const { data, meta } = await repliesResponse.json() as any;
    expect(data.map((t: any) => t.id)).toEqual(["300", "400"]);
    expect(data.find((t: any) => t.id === "400")).toMatchObject({ text: "@alice Thanks!", in_reply_to_tweet_id: "100", in_reply_to_user_id: "10" });
    expect(data.find((t: any) => t.id === "400").entities.mentions).toEqual([{ id: "10", username: "alice" }]);
    expect(data.find((t: any) => t.id === "400").entities.hashtags).toEqual([]);
    expect(meta).toEqual({ result_count: 2, focal_tweet_id: "100", complete_history: false });
    expect(fake.calls.filter((call) => call.method === "GET")).toHaveLength(2);
  });

  it("deduplicates posts, ignores tombstones/promotions, handles empty timelines, and validates missing entities", async () => {
    const tomb = { __typename: "TweetTombstone" };
    const payload = timelinePayload([
      { __typename: "TimelineClearCache" },
      { __typename: "TimelineAddEntries", entries: [
        timelineItem(tweetA, "one"),
        timelineItem(tweetA, "duplicate"),
        timelineItem(tomb, "tomb"),
        { entry_id: "promo", content: { __typename: "TimelineTimelineItem", itemContent: { __typename: "TimelineTweet", promotedMetadata: { id: "ad" }, tweet_results: { result: rawTweet({ rest_id: "99" }) } } } },
        { entry_id: "cursor-bottom", content: { __typename: "TimelineTimelineCursor", cursorType: "Bottom", value: "opaque" } },
      ] },
      { __typename: "TimelineAddEntries", entries: [timelineItem(rawTweet({ rest_id: "101", details: { full_text: "Another" } }), "two")] },
      { __typename: "TimelineReplaceEntry", entry: timelineItem(rawTweet({ rest_id: "102", details: { full_text: "Ignored replacement" } }), "three") },
    ]);
    const fake = scriptedFetch((call) => {
      if (call.url.pathname === "/1.1/guest/activate.json") return guestActivation();
      const user = call.url.searchParams.get("variables")?.includes("empty_account") ?? false;
      return jsonResponse({ body: user ? timelinePayload([{ __typename: "TimelineAddEntries", entries: [] }]) : payload });
    });
    const app = createApp({ fetch: fake.impl });
    const page = await (await app.fetch(request("/v1/users/alice/tweets"), env)).json() as any;
    expect(page.data.map((t: any) => t.id)).toEqual(["100", "101"]);
    expect(page.meta).toEqual({ result_count: 2, requested_limit: null, pinned_count: 0, complete_history: false });
    const empty = await app.fetch(request("/v1/users/empty_account/tweets"), env);
    expect(empty.status).toBe(200);
    expect(await empty.json()).toEqual({ data: [], meta: { result_count: 0, requested_limit: null, pinned_count: 0, complete_history: false } });
  });

  it.each([
    ["unknown profile", "user", "/v1/users/alice", 404, "user_not_found"],
    ["unavailable profile", "user_unavailable", "/v1/users/alice", 404, "user_not_found"],
    ["unknown timeline", "timeline_empty_data", "/v1/users/alice/tweets", 404, "user_not_found"],
    ["missing timeline", "timeline_missing", "/v1/users/alice/tweets", 502, "upstream_invalid_response"],
    ["malformed profile", "malformed", "/v1/users/alice", 502, "upstream_invalid_response"],
    ["missing tweet", "tweet_empty", "/v1/tweets/100", 404, "tweet_not_found"],
    ["missing tweet shape", "tweet_missing", "/v1/tweets/100", 502, "upstream_invalid_response"],
    ["upstream errors with data", "tweet_errors", "/v1/tweets/100/replies", 404, "tweet_not_found"],
  ])("maps %s to a structured error", async (_name, mode, path, status, code) => {
    const bodies: Record<string, unknown> = {
      user: { data: {} },
      user_unavailable: { data: { user: { result: { __typename: "UserUnavailable", reason: "Suspended" } } } },
      timeline_empty_data: { data: {} },
      timeline_missing: { data: { user_result_by_screen_name: { result: { __typename: "User", rest_id: "1" } } } },
      malformed: { data: { user: { result: { __typename: "User", core: {} } } } },
      tweet_empty: { data: {}, errors: [{ message: "not returned" }] },
      tweet_missing: { data: { threaded_conversation_with_injections_v2: { instructions: [] } } },
      tweet_errors: { data: { threaded_conversation_with_injections_v2: { instructions: [{ __typename: "TimelineAddEntries", entries: [] }] } }, errors: [{ message: "something" }] },
    };
    const fake = scriptedFetch((call) => call.url.pathname === "/1.1/guest/activate.json" ? guestActivation() : jsonResponse({ body: bodies[mode] }));
    const response = await createApp({ fetch: fake.impl }).fetch(request(path), env);
    expect(response.status).toBe(status);
    expect((await response.json() as any).error.code).toBe(code);
  });
});
