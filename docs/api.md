# REST API 参考

所有业务接口均为 `GET`，返回 JSON。Base URL 本地为 `http://localhost:8787`，部署后为你的 Worker 域名。**没有实现官方 X API v2 的兼容层**；这里定义的是本项目自己的精简响应结构。

## 路由总览

| 能力 ID | 方法与路径 | 状态 | 说明 |
| --- | --- | --- | --- |
| `user_profile` | `GET /v1/users/:username` | ✅ 200 | 公开资料、头像、网站、可见计数 |
| `user_tweets` | `GET /v1/users/:username/tweets?limit=N` | ✅ 200（数据有限） | 当前访客原创时间线的首批条目，可能有置顶 |
| `tweet` | `GET /v1/tweets/:id` | ✅ 200 | 单条推文及其作者、实体、媒体、引用 |
| `tweet_replies` | `GET /v1/tweets/:id/replies` | ✅ 200（仅子集） | 推文详情中 X 向访客展示的回复 |
| `likes` | `GET /v1/users/:username/likes` | ⛔ 501 | 访客 `likesQuery` 返回 404 |
| `followers` | `GET /v1/users/:username/followers` | ⛔ 501 | 访客 `followersQuery` 返回 404；资料中的粉丝总数仍可读 |
| `following` | `GET /v1/users/:username/following` | ⛔ 501 | 访客 `followingQuery` 返回 404；资料中的关注总数仍可读 |
| `replies_timeline` | `GET /v1/users/:username/replies` | ⛔ 501 | 访客 `UserRepliesTimeline` 返回 404；单条推文回复用 `/v1/tweets/:id/replies` |
| `search` | `GET /v1/search/tweets` | ⛔ 501 | 访客 `SearchByRawQuery` 返回 404 |

机器可读的当前能力清单：`GET /v1/capabilities`。它返回上述每项的 `id / method / path / status / summary / note`，`status` 为 `available` 或 `unavailable`。**501 不是成功代理或空数组**：不可用路由明确告知调用方当前不支持。

### 通用规则

- `:username` 不带 `@`，仅 1–20 位 ASCII 字母、数字、下划线。
- `:id` 为正十进制推文 ID，最长 19 位且不超过 int64 最大值 `9223372036854775807`；不接受 `0`、前导零、负数或 `abc`。
- 仅 `user_tweets` 支持 `limit`，整数 1–100，不允许前导零或重复参数。其他接口传 `limit`、未知参数或有重复参数均返回 400。
- 末尾单个或多个 `/` 会被规范化；其余未知路径返回 404。
- 错误输入在本地校验阶段直接返回 400，不会消耗 X 访客请求。
- 所有响应默认 `Cache-Control: no-store` 和 `X-Content-Type-Options: nosniff`。支持的接口不设置 CDN/浏览器缓存。

## 快速示例

```bash
BASE=http://localhost:8787
curl "$BASE/v1/users/XDevelopers"
curl "$BASE/v1/users/XDevelopers/tweets?limit=2"
curl "$BASE/v1/tweets/20"
curl "$BASE/v1/tweets/2125663835251945846/replies"
curl "$BASE/v1/users/XDevelopers/likes"   # 501，说明访客能力不可用
```

以下为**字段结构示意**（数值和正文仅作示例，实际数据随 X 当时可见内容变化）：

### 1. `GET /v1/users/:username` → `200`

```json
{
  "data": {
    "id": "2244994945",
    "username": "XDevelopers",
    "name": "Developers",
    "bio": "The voice of the X Dev team ...",
    "location": "127.0.0.1",
    "url": "https://docs.x.com/",
    "profile_image_url": "https://pbs.twimg.com/profile_images/.../normal.jpg",
    "banner_url": "https://pbs.twimg.com/profile_banners/...",
    "created_at": "2013-12-14T04:35:55.000Z",
    "verified": true,
    "verified_type": "Business",
    "protected": false,
    "public_metrics": {
      "followers_count": 694906,
      "following_count": 766,
      "post_count": 4397,
      "media_post_count": 832,
      "likes_given_count": 2767
    }
  }
}
```

时间统一转成 UTC ISO 8601。`likes_given_count` 是 X 资料上展示的“给出的喜欢”计数，不是该用户的点赞列表。`verified` 为 `true` 表示 X 标记为蓝标/认证账号；`verified_type` 直接取上游（如 `Business`），缺失为 `null`。资料缺失的字段返回 `null`，不会捏造。`name` 可为空；用于接口定位的 `id` / `username` 必须存在，否则视为上游结构异常。

### 2. `GET /v1/users/:username/tweets?limit=N` → `200`

```json
{
  "data": [
    {
      "id": "2019881223666233717",
      "text": "Officially launching X API Pay-Per-Use\n\n... https://t.co/FS66GuIYJD",
      "created_at": "2026-02-06T21:09:45.000Z",
      "lang": "en",
      "permalink": "https://x.com/XDevelopers/status/2019881223666233717",
      "author": {
        "id": "2244994945",
        "username": "XDevelopers",
        "name": "Developers",
        "profile_image_url": "https://pbs.twimg.com/profile_images/.../normal.jpg"
      },
      "in_reply_to_tweet_id": null,
      "in_reply_to_user_id": null,
      "quoted_tweet": null,
      "is_pinned": true,
      "metrics": {
        "like_count": 5578,
        "reply_count": 798,
        "repost_count": 861,
        "quote_count": 594,
        "bookmark_count": 2790,
        "view_count": 2589023
      },
      "entities": {
        "urls": [
          { "url": "https://t.co/FS66GuIYJD", "expanded_url": "http://developer.x.com", "display_url": "developer.x.com" }
        ],
        "mentions": [],
        "hashtags": [],
        "cashtags": []
      },
      "media": []
    }
  ],
  "meta": {
    "result_count": 1,
    "requested_limit": 1,
    "pinned_count": 1,
    "complete_history": false
  }
}
```

**重要限制**

- 后端用 `UserOriginalsTimeline`（原创时间线），不是已失效的旧帖子时间线，也不含用户回复页签。返回顺序为 X 置顶优先 + 首批条目，通常总计约 5 条，可能更少或为空数组。
- **没有分页、`since_id`、`until`、`cursor` 或历史全量。** 实测把请求数从 20 提高到 100，返回数量仍是同一小批，且没有可用的继续翻页游标。这里的 `limit` 只是在已取回并去重后的列表上做本地截取，所以 `limit=100` 不代表会返回 100 条。
- `meta.complete_history` **始终为 `false`**：明确提示这不是完整历史；`result_count` 只是本次响应条数，不是账号总推文数（总数见资料里的 `post_count`）。
- 置顶条目先加入结果。`pinned_count` 是所选结果里 `is_pinned=true` 的数量。若 `limit` 截断置顶以外的条目，不会额外补足。
- 非置顶条目的 `is_pinned` 为 `false`；回复接口和引用嵌套中也为 `false`。推广条目、游标、墓碑/不可用推文不会进入结果；同一 ID 重复出现时只保留首次。
- 推文正文优先使用 `note_tweet` 长文，否则使用当前 `details.full_text`。仅解码 HTML 实体（例如 `&amp;` → `&`、`&#39;` → `'`），保留正文原样换行和链接，不重写文本、不自动展开 t.co。

### 3. `GET /v1/tweets/:id` → `200`

```json
{
  "data": {
    "id": "20",
    "text": "just setting up my twttr",
    "created_at": "2006-03-21T20:50:14.000Z",
    "lang": "en",
    "permalink": "https://x.com/jack/status/20",
    "author": {
      "id": "12",
      "username": "jack",
      "name": "jack",
      "profile_image_url": "https://pbs.twimg.com/profile_images/.../normal.jpg"
    },
    "in_reply_to_tweet_id": null,
    "in_reply_to_user_id": null,
    "quoted_tweet": null,
    "is_pinned": false,
    "metrics": {
      "like_count": 326921,
      "reply_count": 19258,
      "repost_count": 125151,
      "quote_count": 8123,
      "bookmark_count": 25519,
      "view_count": null
    },
    "entities": { "urls": [], "mentions": [], "hashtags": [], "cashtags": [] },
    "media": []
  }
}
```

`data` 与时间线中的单条推文同结构。关键字段：

| 字段 | 类型与含义 |
| --- | --- |
| `text` / `created_at` / `lang` / `permalink` | 规范化正文（长文优先）、UTC ISO 时间、语言、公开永久链接；缺失为 `null`。无可用作者时 `permalink` 为 `null` |
| `author` | `{id, username, name, profile_image_url}`；原始数据缺失或不可用时为 `null`，**不是**把作者默认为请求者或样本账号 |
| `in_reply_to_tweet_id` / `in_reply_to_user_id` | 所回复的推文 ID、被回复用户 ID，顶层非回复为 `null` |
| `quoted_tweet` | 引用推文，递归使用同一结构（最多展开两层）；无引用或上游仅给不可用占位时为 `null` |
| `metrics` | `like_count`（上游 `favorite_count`）、`reply_count`、`repost_count`（`retweet_count`）、`quote_count`、`bookmark_count`、`view_count`，缺失/非法为 `null` |
| `entities.urls` | `{url, expanded_url, display_url}` 数组，文本中的链接实体 |
| `entities.mentions` | `{id, username}` 数组，ID 保留为字符串以免超长整数丢精度 |
| `entities.hashtags` / `cashtags` | `{tag}` 数组；X Web 原始实体的标签可能自带 `#`/`$` 或被上游清洗，此处不额外改写成另一种语义 |
| `media` | 见下 |

`media` 每项：`{id, type, url, expanded_url, alt_text, width, height, duration_ms, variants}`。`url` 为图片或视频预览地址；`original_info` 提供尺寸；视频/动图的 `duration_ms` 来自 `video_info.duration_millis`，图片为 `null`。`variants` 每项 `{content_type, url, bitrate}`，HLS（`application/x-mpegURL`）通常没有码率。**媒体地址只是引用 X 的 CDN；是否仍可访问、地区限制及内容由 X 决定，本项目不下载、不转存。**

账号的统计/媒体数据、时间线及回复均以 X 实际给匿名的内容为准；受保护账号、敏感内容、已删除、受限地区、年龄/登录限制的帖子可能缺失或返回 404。`metrics` 是抓取时刻的自报值，不保证准确或后续不变。

### 4. `GET /v1/tweets/:id/replies` → `200`

响应 `{ "data": [<NormalizedTweet>, ...], "meta": {...} }`，每个元素与上面的推文同构。

```json
{
  "data": [
    {
      "id": "2125665358392746231",
      "text": "@XDevelopers Official Java and C# SDKs will make the X API far more accessible.",
      "in_reply_to_tweet_id": "2125663835251945846",
      "in_reply_to_user_id": "2244994945",
      "is_pinned": false,
      "entities": {
        "mentions": [{ "id": "2244994945", "username": "XDevelopers" }],
        "urls": [],
        "hashtags": [],
        "cashtags": []
      }
    }
  ],
  "meta": {
    "result_count": 1,
    "focal_tweet_id": "2125663835251945846",
    "complete_history": false
  }
}
```

上例为节选，真实条目还含与前节相同的全部字段。`meta.focal_tweet_id` 始终等于你请求的规范化数字 ID。**只返回该次访客推文详情里实际附带的回复条目**（包括会话模块中能为访客看到的推文），不是完整回复树，也不代表回复总数；不提供回复翻页。当前实现不按 `in_reply_to_tweet_id` 深度过滤嵌套对话，调用方若只需直接回复应按此字段筛选。需要明确 URL 时，所有接口均为 JSON，不提供 CSV、XML 或流式输出。

## 错误响应

统一结构：

```json
{
  "error": {
    "code": "invalid_query",
    "message": "Query parameter \"limit\" must be an integer between 1 and 100.",
    "status": 400,
    "parameter": "limit"
  }
}
```

可选字段：`parameter`（本地校验问题参数）、`capability`（不可用能力 ID）、`request_id`（X 的 `x-request-id` / `x-transaction-id`）、`upstream`（经裁剪的 X 错误信息或最多 2048 字符原文；结构随上游而变）。**不会返回访客 token、Web bearer、Cookie 或内部请求 URL。**

| HTTP 状态 | `error.code` | 何时出现 |
| --- | --- | --- |
| 400 | `invalid_path` | 用户名、推文 ID 格式非法，路径百分号编码损坏，或 `id=0`/前导零 |
| 400 | `invalid_query` | 不允许/重复/空/越界的查询参数，或仅支持 GET 的接口被以其他参数访问 |
| 401 | `unauthorized` | 已设置 `API_KEY` 但请求未带或带错 `Authorization: Bearer <API_KEY>`；同时返回 `WWW-Authenticate: Bearer realm="x-proxy"` |
| 404 | `not_found` | Worker 没有匹配的 API 路由 |
| 404 | `user_not_found` | X 返回空结果、未知用户名或不可用账号 |
| 404 | `tweet_not_found` | X 详情没有请求的推文，包括 HTTP 200 但 `errors` + 空 `data` 或没有该聚焦 ID |
| 405 | `method_not_allowed` | 已匹配路由收到非 GET 方法；返回 `Allow: GET` |
| 429 | `upstream_rate_limited` | X 对访客激活或 GraphQL 返回 429；透传 `Retry-After` 和 `x-rate-limit-*` / `x-app-rate-limit-*` 等允许的限流信息，**不重试** |
| 500 | `internal_error` | 未预期内部错误，响应不含堆栈与秘密 |
| 501 | `capability_unavailable` | 匹配当前声明的不可用路由；`error.capability` 给出具体 ID；需先通过可选的 `API_KEY` 检查 |
| 502 | `guest_session_unavailable` | 访客激活返回非 2xx（429 除外）、非 JSON/没有有效 `guest_token` 或超限；`upstream` 可能为 X 的错误 JSON 或 `{raw}` |
| 502 | `upstream_endpoint_unavailable` | 支持查询在刷新访客后仍返回 401/403/404；通常意味着查询 ID 变更、访客被限制或网络/WAF 阻挡 |
| 502 | `upstream_invalid_response` | 上游 2xx 但非 JSON、响应不是对象、规范化后发现必要结构缺失 |
| 502 | `upstream_protocol_error` | GraphQL 返回其他非 2xx（如 5xx、400、422），含裁剪 `upstream` |
| 502 | `upstream_response_too_large` | 声明的 `Content-Length` 或实际响应正文超过 4 MiB |
| 502 | `upstream_unreachable` | fetch 网络异常（含 DNS、连接被拒）；不会跟随重定向到其他域名 |
| 504 | `upstream_timeout` | 上游调用超过单次 15 秒超时；重试可能使总耗时更长 |

**容易混淆的边界**：404 只说明本次 X 没返回目标；不区分已删除、被保护、被封禁还是地区限制。429/502/504 是上游或网络异常，不代表对应能力“不可用”。未知用户请用 404 `user_not_found`，不支持的能力请用 501 `capability_unavailable`。

## 可选 Worker 访问控制

`API_KEY` 是**你自己部署的 Worker**的密钥，不是 X 的凭据。未配置时，REST 接口公开可调用（方便本地）且上游只使用访客身份；配置后，`/v1/*`（含 501 和 404 的未命中 API 路径）需先通过 Bearer 校验。`/`、`/healthz`、`/v1/capabilities` 为公开服务元信息。比较使用 SHA-256 摘要的恒定时间比较；不要把该 key 发给 X 或在 URL 中传递。它只保护 Worker，不提供用户级配额、OAuth、IP 限速或计费。

## 响应头

- 成功代理响应可能包含从 X 允许列表透传的 `x-rate-limit-*`、`x-app-rate-limit-*`、`retry-after`、`x-request-id`、`x-transaction-id`、`api-version`。这些是 **X 上游访客**的限额/追踪信息，不是本项目对你的调用配额。
- 不透传 `set-cookie`、`location`、`content-encoding`、任意 `x-*` 或原始请求/响应头。
- 本项目当前没有缓存响应、离线存储、ETag、分页链接或 SSE。
