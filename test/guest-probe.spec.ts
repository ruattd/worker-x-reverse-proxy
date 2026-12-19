import { describe, expect, it } from "vitest";
import { renderMarkdown, runCapabilityChecks } from "../scripts/lib/guest-probe";
import { guestActivation, jsonResponse, scriptedFetch } from "./helpers/fake-x";
import { detailPayload, profilePayload, rawTweet, replyTweet, timelineItem, timelinePayload } from "./helpers/graphql-fixtures";

/**
 * Deterministic tests for the live-report runner. The fake below plays X at
 * the network boundary so we can assert how real capability drift and
 * transient upstream failures are classified without touching the network.
 */
function fakeX(rawOutcomes: Record<string, () => Response> = {}) {
  return scriptedFetch((call) => {
    if (call.url.pathname === "/1.1/guest/activate.json") return guestActivation(`guest-${Math.random()}`);
    const op = call.url.pathname.split("/").at(-1)!;
    if (op === "UserByScreenName") return jsonResponse({ body: profilePayload() });
    if (op === "UserOriginalsTimeline") return jsonResponse({ body: timelinePayload() });
    if (op === "TweetDetail") {
      return jsonResponse({ body: detailPayload([timelineItem(rawTweet(), "tweet-100"), { entry_id: "conv", content: { __typename: "TimelineTimelineModule", items: [{ item: { itemContent: { __typename: "TimelineTweet", tweet_results: { result: replyTweet } } } }] } }]) });
    }
    // Raw probes for declared-unavailable capabilities. Fresh activation and
    // identical headers/path shape as production, only the response is faked.
    return rawOutcomes[op]?.() ?? jsonResponse({ status: 404, rawBody: "" });
  });
}

describe("live capability report classification", () => {
  it("confirms available routes only with 200 + valid shape, and unavailable routes only with 501 + fresh raw 404", async () => {
    const fake = fakeX();
    const report = await runCapabilityChecks({ fetch: fake.impl as typeof fetch });
    expect(report.overall).toBe("pass");
    expect(report.summary).toEqual({ total: 9, passed: 9, failed: 0, shown_available: 4, shown_unavailable: 5 });
    const byId = Object.fromEntries(report.checks.map((check) => [check.id, check]));
    for (const id of ["user_profile", "user_tweets", "tweet", "tweet_replies"]) {
      expect(byId[id]!.declared_status).toBe("available");
      expect(byId[id]!.worker.http_status).toBe(200);
      expect(byId[id]!.outcome).toBe("pass");
      expect(byId[id]!.upstream_probe).toBeUndefined();
    }
    expect(byId.user_tweets!.worker.sample_count).toBe(1);
    expect(byId.tweet_replies!.worker.sample_count).toBe(1);
    expect(byId.tweet!.path).toBe("/v1/tweets/100");
    expect(report.sample.tweet_id_source).toBe("timeline");
    for (const [id, operation] of Object.entries({ likes: "likesQuery", followers: "followersQuery", following: "followingQuery", replies_timeline: "UserRepliesTimeline", search: "SearchByRawQuery" })) {
      const check = byId[id]!;
      expect(check.declared_status).toBe("unavailable");
      expect(check.worker).toMatchObject({ http_status: 501, code: "capability_unavailable" });
      expect(check.upstream_probe).toMatchObject({ operation, stage: "graphql", http_status: 404, data_present: false });
      expect(check.outcome).toBe("pass");
      expect(check.verdict).toContain("确认不可用");
    }
    // Unavailable routes never trigger a Worker→X call, only the separate raw probe.
    const workerGraphCalls = fake.calls.filter((call) => call.method === "GET" && ["likesQuery", "followersQuery", "followingQuery", "UserRepliesTimeline", "SearchByRawQuery"].includes(call.url.pathname.split("/").at(-1)!));
    expect(workerGraphCalls).toHaveLength(5);
    expect(fake.calls.filter((call) => call.url.pathname === "/1.1/guest/activate.json").length).toBe(1 + 5);
    const summary = renderMarkdown(report);
    expect(summary).toContain("All 9 checks matched");
    expect(summary).toContain("`GET /v1/users/XDevelopers`");
    expect(summary).toContain("公开账号资料");
    expect(summary).not.toContain("guest-");
  });

  it("flags upstream availability drift, rate limits, malformed-query errors and server failures as attention instead of unavailable", async () => {
    const fake = fakeX({
      likesQuery: () => jsonResponse({ body: { data: { likes: { entries: [{ id: "1" }] } } } }),
      followersQuery: () => jsonResponse({ status: 429, body: { errors: [{ message: "Rate limit exceeded" }] } }),
      followingQuery: () => jsonResponse({ status: 422, body: { errors: [{ message: "variable mismatch" }] } }),
      UserRepliesTimeline: () => jsonResponse({ status: 500, body: { errors: [{ message: "server error" }] } }),
      SearchByRawQuery: () => jsonResponse({ body: { data: {} } }),
    });
    const report = await runCapabilityChecks({ fetch: fake.impl as typeof fetch });
    expect(report.overall).toBe("attention");
    const byId = Object.fromEntries(report.checks.map((check) => [check.id, check]));
    for (const id of ["user_profile", "user_tweets", "tweet", "tweet_replies"]) expect(byId[id]!.outcome).toBe("pass");
    expect(byId.likes).toMatchObject({ outcome: "fail", upstream_probe: { http_status: 200, data_present: true } });
    expect(byId.likes!.verdict).toContain("上游可能已可用");
    expect(byId.followers).toMatchObject({ outcome: "fail", upstream_probe: { http_status: 429 } });
    expect(byId.followers!.verdict).toContain("限流");
    expect(byId.following).toMatchObject({ outcome: "fail", upstream_probe: { http_status: 422 } });
    expect(byId.following!.verdict).toContain("探测变量不符");
    expect(byId.replies_timeline).toMatchObject({ outcome: "fail", upstream_probe: { http_status: 500 } });
    expect(byId.replies_timeline!.verdict).toContain("不确定");
    // HTTP 200 without data is not evidence of a new usable endpoint.
    expect(byId.search).toMatchObject({ outcome: "fail", upstream_probe: { http_status: 200, data_present: false } });
    expect(byId.search!.verdict).toContain("不确定");
    expect(report.summary).toEqual({ total: 9, passed: 4, failed: 5, shown_available: 4, shown_unavailable: 5 });
    const summary = renderMarkdown(report);
    expect(summary).toContain("5 of 9 checks need attention");
    expect(summary).toContain("HTTP 429");
    expect(summary).toContain("HTTP 422");
  });

  it("reports transient activation failure as inconclusive for raw probes and a failed Worker call for available routes", async () => {
    const fake = scriptedFetch((call) => {
      if (call.url.pathname === "/1.1/guest/activate.json") return jsonResponse({ status: 503, rawBody: "maintenance" });
      return guestActivation();
    });
    const report = await runCapabilityChecks({ fetch: fake.impl as typeof fetch });
    expect(report.overall).toBe("attention");
    expect(report.summary.passed).toBe(0);
    expect(report.checks).toHaveLength(9);
    for (const check of report.checks) {
      expect(check.outcome).toBe("fail");
      if (check.upstream_probe) {
        expect(check.upstream_probe).toMatchObject({ stage: "activation", http_status: 503 });
        expect(check.verdict).toContain("不确定");
      } else {
        expect(check.worker.http_status).toBe(502);
        expect(check.worker.code).toBe("guest_session_unavailable");
      }
    }
    // Neither an available route's Worker call nor a raw probe retries a 503
    // activation error: 4 Worker routes + 5 raw probes = 9 activation attempts.
    expect(fake.calls.filter((call) => call.url.pathname === "/1.1/guest/activate.json")).toHaveLength(9);
  });
});
