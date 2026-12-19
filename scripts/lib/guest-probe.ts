import { createApp } from "../../src/app";
import { REST_CAPABILITIES, type RestCapability } from "../../src/capabilities";
import {
  DEFAULT_WEB_BEARER,
  X_WEB_GUEST_RELAY_FLAGS,
  X_WEB_TIMELINE_FEATURES,
  xWebHeaders,
} from "../../src/x-client";

export type CheckOutcome = "pass" | "fail";

export interface WorkerEvidence {
  path: string;
  http_status: number;
  code?: string;
  detail: string;
  sample_count?: number;
}

export interface UpstreamProbe {
  operation: string;
  query_id: string;
  stage: "activation" | "graphql";
  http_status: number | null;
  data_present?: boolean;
  detail: string;
}

export interface CapabilityCheck {
  id: string;
  method: "GET";
  path: string;
  declared_status: RestCapability["status"];
  declared_summary: string;
  worker: WorkerEvidence;
  upstream_probe?: UpstreamProbe;
  outcome: CheckOutcome;
  verdict: string;
  reason: string;
}

export interface CapabilityReport {
  generated_at: string;
  source: "x-web-guest";
  overall: "pass" | "attention";
  summary: {
    total: number;
    passed: number;
    failed: number;
    shown_available: number;
    shown_unavailable: number;
  };
  sample: {
    username: string;
    focal_tweet_id: string;
    tweet_id_source: "timeline" | "fallback";
  };
  checks: CapabilityCheck[];
  notes: string[];
}

const origin = "https://worker-capability-check.invalid";
const username = "XDevelopers";
const fallbackTweetId = "20";

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const isString = (value: unknown): value is string => typeof value === "string" && value.length > 0;

/**
 * Candidate private operations for capabilities declared unavailable in the
 * REST layer. These were found in X's logged-in web bundles but consistently
 * returned HTTP 404 to guest identities. They are deliberately NOT in
 * src/x-client.ts and are never called by the Worker. This raw probe only
 * observes whether guest access changes; a 200 with data means the declared
 * unavailable status is stale and needs a new adapter plus contract tests.
 */
const guestProbes: Readonly<Record<string, { name: string; id: string; variables: Json }>> = {
  likes: {
    name: "likesQuery",
    id: "kwtmtpE14sVcfYti69Je8g",
    variables: { count: 20, cursor: null, userId: "2244994945", ...X_WEB_GUEST_RELAY_FLAGS },
  },
  followers: {
    name: "followersQuery",
    id: "JiTsrMohOngKBs_HuOlwew",
    variables: { count: 20, cursor: null, screenName: username, ...X_WEB_GUEST_RELAY_FLAGS },
  },
  following: {
    name: "followingQuery",
    id: "56nJS4dpNZmY4IPBwc0SpQ",
    variables: { count: 20, cursor: null, screenName: username, ...X_WEB_GUEST_RELAY_FLAGS },
  },
  replies_timeline: {
    name: "UserRepliesTimeline",
    id: "7rvZszhN_CthstZssnk_-A",
    variables: { count: 20, cursor: null, screenName: username, ...X_WEB_GUEST_RELAY_FLAGS },
  },
  search: {
    name: "SearchByRawQuery",
    id: "QdL99vVCm2_RvhKJ4Bdd5g",
    variables: {
      rawQuery: "from:XDevelopers",
      product: "Latest",
      count: 20,
      cursor: null,
      querySource: null,
      withMediaGridTweet: false,
      ...X_WEB_GUEST_RELAY_FLAGS,
    },
  },
};

async function rawGuestGraphql(
  operation: string,
  queryId: string,
  variables: Json,
  options: { fetch: typeof fetch; webBearer?: string },
): Promise<UpstreamProbe> {
  const fetchImpl = options.fetch;
  const webBearer = options.webBearer ?? DEFAULT_WEB_BEARER;
  const signal = AbortSignal.timeout(15_000);
  try {
    const activation = await fetchImpl("https://api.x.com/1.1/guest/activate.json", {
      method: "POST",
      headers: xWebHeaders(webBearer),
      redirect: "manual",
      signal,
    });
    if (!activation.ok) {
      return { operation, query_id: queryId, stage: "activation", http_status: activation.status, detail: `Guest activation returned HTTP ${activation.status}` };
    }
    const tokenData: unknown = await activation.json();
    const token = isObject(tokenData) && typeof tokenData.guest_token === "string" ? tokenData.guest_token : "";
    if (!token) {
      return { operation, query_id: queryId, stage: "activation", http_status: activation.status, detail: "Guest activation returned no token" };
    }
    const url = new URL(`/graphql/${queryId}/${operation}`, "https://api.x.com");
    url.searchParams.set("variables", JSON.stringify(variables));
    url.searchParams.set("features", JSON.stringify(X_WEB_TIMELINE_FEATURES));
    const response = await fetchImpl(url, { headers: xWebHeaders(webBearer, token), redirect: "manual", signal });
    const text = await response.text();
    let dataPresent = false;
    let detail = `HTTP ${response.status}`;
    try {
      const body: unknown = JSON.parse(text);
      if (isObject(body) && isObject(body.data)) {
        dataPresent = Object.keys(body.data).length > 0;
        if (dataPresent) detail += `, data keys: ${Object.keys(body.data).slice(0, 4).join(", ")}`;
      }
      if (isObject(body) && Array.isArray(body.errors) && body.errors.length > 0) {
        const first: unknown = body.errors[0];
        const message = isObject(first) && typeof first.message === "string" ? first.message.slice(0, 160) : "GraphQL error";
        detail += `, error: ${message}`;
      }
    } catch {
      detail += text.length === 0 ? ", empty body" : ", non-JSON body";
    }
    return { operation, query_id: queryId, stage: "graphql", http_status: response.status, data_present: dataPresent, detail };
  } catch (error) {
    return {
      operation, query_id: queryId, stage: "activation", http_status: null,
      detail: `network error: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

function workerFailure(path: string, error: unknown): WorkerEvidence {
  return {
    path,
    http_status: 0,
    detail: `check itself failed: ${error instanceof Error ? error.message : String(error)}`,
  };
}

/**
 * Exercise the actual Worker request handler against real X guest endpoints.
 * Every declared capability is represented by exactly one result entry.
 */
export async function runCapabilityChecks(options: { fetch?: typeof fetch; webBearer?: string } = {}): Promise<CapabilityReport> {
  const fetchImpl = options.fetch ?? fetch;
  const app = createApp({ fetch: fetchImpl });
  const env = options.webBearer ? { X_WEB_BEARER: options.webBearer } : {};

  const callWorker = async (path: string): Promise<{ response?: Response; evidence: WorkerEvidence }> => {
    try {
      const response = await app.fetch(new Request(origin + path), env);
      const body: unknown = await response.clone().json().catch(() => undefined);
      const code = isObject(body) && isObject(body.error) && isString(body.error.code) ? body.error.code : undefined;
      return { response, evidence: { path, http_status: response.status, ...(code ? { code } : {}), detail: `HTTP ${response.status}${code ? ` (${code})` : ""}` } };
    } catch (error) {
      return { evidence: workerFailure(path, error) };
    }
  };

  const checks: CapabilityCheck[] = [];
  let focalTweetId = fallbackTweetId;
  let tweetIdSource: "timeline" | "fallback" = "fallback";

  // Run the timeline check before the two tweet checks to use a live focal ID.
  const ordered = [
    ...REST_CAPABILITIES.filter((item) => item.id === "user_profile" || item.id === "user_tweets"),
    ...REST_CAPABILITIES.filter((item) => item.id === "tweet" || item.id === "tweet_replies"),
    ...REST_CAPABILITIES.filter((item) => item.status === "unavailable"),
  ];
  const results = new Map<string, CapabilityCheck>();

  for (const capability of ordered) {
    const path = capability.path.replace(":username", username).replace(":id", focalTweetId);
    if (capability.status === "available") {
      const { response, evidence } = await callWorker(path);
      let outcome: CheckOutcome = "fail";
      let verdict = "❌ 未通过";
      let reason = evidence.detail;
      let body: unknown;
      try { body = response?.ok ? await response.json() : undefined; } catch { body = undefined; }
      if (response?.status === 200 && isObject(body)) {
        const data = body.data;
        if (capability.id === "user_profile") {
          if (isObject(data) && isString(data.id) && isString(data.username) && isObject(data.public_metrics)) {
            outcome = "pass"; verdict = "✅ 可用"; reason = `200，资料有效（@${data.username}，id=${data.id}）`;
          } else { reason = "200 但资料字段不完整，X 内部格式可能已变化"; }
        } else if (capability.id === "user_tweets") {
          if (Array.isArray(data) && data.every((item) => isObject(item) && isString(item.id) && typeof item.text === "string") && isObject(body.meta) && body.meta.complete_history === false) {
            evidence.sample_count = data.length;
            outcome = "pass"; verdict = "✅ 可用"; reason = `200，返回 ${data.length} 条可选推文；limit 与游标限制仍是设计行为`;
            const first = data.find((item) => isObject(item) && item.is_pinned === false && isString(item.id));
            if (first && isObject(first) && isString(first.id)) { focalTweetId = first.id; tweetIdSource = "timeline"; }
          } else { reason = "200 但推文时间线结构无效"; }
        } else if (capability.id === "tweet") {
          if (isObject(data) && data.id === focalTweetId && typeof data.text === "string" && isObject(data.metrics)) {
            outcome = "pass"; verdict = "✅ 可用"; reason = `200，推文 ${data.id} 有效`;
          } else { reason = "200 但推文结构无效或 ID 不匹配"; }
        } else if (capability.id === "tweet_replies") {
          if (Array.isArray(data) && data.every((item) => isObject(item) && isString(item.id) && typeof item.text === "string") && isObject(body.meta) && body.meta.focal_tweet_id === focalTweetId && body.meta.complete_history === false) {
            evidence.sample_count = data.length;
            outcome = "pass"; verdict = "✅ 可用"; reason = `200，推文 ${focalTweetId} 的访客可见回复 ${data.length} 条`;
          } else { reason = "200 但回复结构无效或不属于聚焦推文"; }
        }
      }
      if (capability.id === "tweet" || capability.id === "tweet_replies") {
        if (tweetIdSource === "fallback" && evidence.sample_count === undefined) reason += `（样本 ID ${focalTweetId}）`;
      }
      const check: CapabilityCheck = { id: capability.id, method: capability.method, path, declared_status: capability.status, declared_summary: capability.summary, worker: evidence, outcome, verdict, reason };
      results.set(capability.id, check);
      continue;
    }

    // Declared unavailable: confirm our explicit 501 and probe raw guest access.
    const { response, evidence } = await callWorker(path);
    const body: unknown = response ? await response.clone().json().catch(() => undefined) : undefined;
    const explicit501 = response?.status === 501 && isObject(body) && isObject(body.error)
      && body.error.code === "capability_unavailable" && body.error.capability === capability.id;
    const probeSpec = guestProbes[capability.id];
    if (!probeSpec) throw new Error(`Missing raw guest probe for declared-unavailable capability: ${capability.id}`);
    const probe = await rawGuestGraphql(probeSpec.name, probeSpec.id, probeSpec.variables, {
      fetch: fetchImpl,
      ...(options.webBearer ? { webBearer: options.webBearer } : {}),
    });
    evidence.detail = `${evidence.detail}; raw guest ${probeSpec.name}: ${probe.detail}`;
    let outcome: CheckOutcome = "fail";
    let verdict = "⚠️ 探测不确定";
    let reason = `Worker: ${explicit501 ? "明确返回 501" : evidence.detail}；上游访客探测: ${probe.detail}`;
    if (explicit501 && probe.stage === "graphql" && probe.http_status === 200 && probe.data_present) {
      verdict = "🟡 上游可能已可用";
      reason = `声明不可用已过时：访客 ${probeSpec.name} 返回 200 且有数据。请更新适配器、能力清单与测试。`;
    } else if (explicit501 && probe.stage === "graphql" && probe.http_status === 404 && !probe.data_present) {
      outcome = "pass"; verdict = "⛔ 确认不可用"; reason = `Worker 明确返回 501；X 访客 ${probeSpec.name} 返回 HTTP 404（可能是登录限制或查询变更）`;
    } else if (!explicit501) {
      verdict = "❌ Worker 行为与声明不符"; reason = `声明不可用应返回 501 capability_unavailable，实际为 ${evidence.detail}`;
    } else if (probe.stage === "graphql" && probe.http_status === 422) {
      verdict = "🟡 上游查询存在但探测变量不符"; reason = `Worker: 501；原始访客探测 ${probeSpec.name} 返回 422，内部变量定义可能变更。请复核该能力是否可用，不能据此宣称已支持。`;
    } else if (probe.http_status === 429) {
      verdict = "🟡 限流，无法确认"; reason = `Worker: 501；上游访客探测被限流（HTTP 429），稍后重跑。`;
    }
    const check: CapabilityCheck = { id: capability.id, method: capability.method, path, declared_status: capability.status, declared_summary: capability.summary, worker: evidence, upstream_probe: probe, outcome, verdict, reason };
    results.set(capability.id, check);
  }

  for (const capability of REST_CAPABILITIES) {
    const result = results.get(capability.id);
    if (!result) throw new Error(`No capability check was run for ${capability.id}`);
    checks.push(result);
  }
  const passed = checks.filter((check) => check.outcome === "pass").length;
  return {
    generated_at: new Date().toISOString(),
    source: "x-web-guest",
    overall: passed === checks.length ? "pass" : "attention",
    summary: {
      total: checks.length,
      passed,
      failed: checks.length - passed,
      shown_available: checks.filter((check) => check.declared_status === "available").length,
      shown_unavailable: checks.filter((check) => check.declared_status === "unavailable").length,
    },
    sample: { username, focal_tweet_id: focalTweetId, tweet_id_source: tweetIdSource },
    checks,
    notes: [
      "结果只描述本次运行时的 X 访客体验；内部接口不是官方契约，随时可能改版或限流。",
      "可用接口以实际 HTTP 200 与规范化响应结构双重校验。",
      "不可用接口校验 Worker 明确返回 501，并直接探测 X 访客 GraphQL；404 才记作确认不可用。",
      "422、429、网络异常或上游返回可用数据都会使检查失败并标记需关注。",
    ],
  };
}

/** Render a self-contained GitHub Actions / Markdown summary. */
export function renderMarkdown(report: CapabilityReport): string {
  const lines: string[] = [];
  lines.push("# X guest REST API capability report", "");
  const headline = report.overall === "pass"
    ? `✅ All ${report.summary.total} checks matched the declared contract`
    : `⚠️ ${report.summary.failed} of ${report.summary.total} checks need attention`;
  lines.push(`**${headline}**`, "");
  lines.push(`- Generated (UTC): \`${report.generated_at}\``);
  lines.push(`- Source: X Web guest GraphQL (\`api.x.com\`); no X developer Bearer Token or user login used`);
  lines.push(`- Sample profile: [@${report.sample.username}](https://x.com/${report.sample.username}); tweet sample ID \`${report.sample.focal_tweet_id}\` (${report.sample.tweet_id_source})`);
  lines.push("");
  lines.push("## Which endpoints work right now?", "");
  lines.push("| Capability | REST endpoint | What it returns | Declared | Worker result | X guest probe | Check |");
  lines.push("| --- | --- | --- | --- | --- | --- | --- |");
  for (const check of report.checks) {
    const declared = check.declared_status === "available" ? "可用" : "不可用";
    let worker: string;
    let upstream: string;
    if (check.declared_status === "available") {
      worker = `真实访客请求：${check.worker.http_status === 200 ? "HTTP 200" : `HTTP ${check.worker.http_status}`}`;
      upstream = check.worker.http_status === 200 ? "经 Worker 代理成功" : check.reason;
    } else {
      worker = `HTTP ${check.worker.http_status}${check.worker.code ? ` \`${check.worker.code}\`` : ""}`;
      upstream = check.upstream_probe
        ? `\`${check.upstream_probe.operation}\` → ${check.upstream_probe.http_status === null ? "network error" : `HTTP ${check.upstream_probe.http_status}`}`
        : "not probed";
    }
    lines.push(`| \`${check.id}\` | \`${check.method} ${check.path}\` | ${check.declared_summary} | ${declared} | ${worker} | ${upstream} | ${check.verdict} |`);
  }
  lines.push("", "## Evidence and interpretation", "");
  for (const check of report.checks) {
    lines.push(`- **${check.id}** — ${check.verdict}. ${check.reason}`);
  }
  lines.push("", "## Notes", "");
  for (const note of report.notes) lines.push(`- ${note}`);
  lines.push("", "> 🤖 Generated from live probes. These are private, unofficial X web interfaces and may break without notice.", "");
  return lines.join("\n");
}
