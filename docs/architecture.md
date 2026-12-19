# 架构与工作原理

## 一句话

`Client → Worker (可选 API_KEY 鉴权 → 校验/路由 → 访客 XWebClient → JSON 规范化) → X Web 内部 GraphQL`

这并非真正穿透 X 官方 API 的 HTTP 反向代理，而是把 X 对已登出网页访客提供的数据整理成稳定的只读 REST 门面。**故意只走 guest 匿名身份，不实现或接受 X 账号登录态、Cookie 注入、CSRF/OAuth 用户会话。**

## 访客请求链路

1. 调用方请求例如 `GET /v1/users/XDevelopers`。
2. Worker 先检查路由、方法与参数格式，不合法直接 400/404/405；设置了 `API_KEY` 时先校验调用方的 Bearer。调用方自带的 `Authorization`、`Cookie`、`x-guest-token` 等**绝不转发**。
3. `XWebClient` 需要访客令牌时向 `https://api.x.com/1.1/guest/activate.json` 发 POST。请求使用 X 前端公开打包的 Web bearer（`DEFAULT_WEB_BEARER`）与浏览器 UA，`Accept: */*`；返回 `{guest_token:"…"}`。这里的 Web bearer 是公开前端标识，不是官方开发者 API 的 App-only Token，更不是用户密码。
4. GraphQL 请求固定到 `https://api.x.com/graphql/<queryId>/<OperationName>`，使用 `GET` + `variables`/`features`（资料还带 `fieldToggles`）查询参数，携带 `x-guest-token`。**仅 GET GraphQL**；POST 形式不可靠，本项目不用。`api.x.com` 是本次实测可用入口，旧 `x.com/i/api/...` 路径不适用。
5. Worker 对原始响应裁剪/规范化（见 `src/transform.ts`），按本文档的稳定结构返回 JSON。所有上游请求使用 `redirect: "manual"`，不会把携带访客 token 的请求重定向到其他主机。

### 实际使用的内部操作

| 用途 | Operation | Query ID（可能轮换） | 关键变量 |
| --- | --- | --- | --- |
| 账号资料 | `UserByScreenName` | `KybxDj9RrADIITXlGG8kpw` | `screen_name`、safety/guest 能力标志 |
| 原创时间线 | `UserOriginalsTimeline` | `qDyHTrbT1dyt8_1IdmoTdA` | `screenName`、`count:20`、`cursor:null`、`sortByMostLiked:false` 及 14 个 relay 能力标志 |
| 推文详情（正文与可见回复共用） | `TweetDetail` | `iWMJEy_rWIJ0kgAUcIY2Og` | `focalTweetId`、`withFocalTweet:false` 及 relay 能力标志 |

标志值均为游客模式下的布尔值。内部查询要求特定 timeline features 与 relay provider 变量；缺字段可能触发校验错误，随意增减也可能导致空数据。这些常量集中在 `src/x-client.ts`，隔离在 adapter 层，REST 输出不泄漏 X 原始字段。**内部操作名称与实现均不是稳定公开契约。**

### guest 令牌生命周期与重试

- 访客令牌只缓存在当前 Worker isolate 的 `XWebClient` 内存中，TTL 为 20 分钟（低于 X 访客 Cookie 的 9000 秒），到期重激活。不写磁盘、KV、数据库、日志，也不跨 isolate 共享。Cloudflare 冷启动、回收或多实例会各自激活一次，这是正常行为。
- 同一 isolate 的并发首次请求共享一个进行中的 activation Promise，避免同时触发多次激活；失败不会缓存。
- GraphQL 返回 401/403/404 时，使旧令牌失效并**最多重试一次同一个查询**：重新激活后若仍失败，返回 502 `upstream_endpoint_unavailable`。因此支持查询最多两次 GraphQL；429 不重试；超时/网络错误不重试；重试是否再次激活取决于缓存状态。
- 单次上游 fetch 的超时由 `AbortController` 控制为 15 秒（涵盖读响应体），响应体上限 4 MiB。上游非 JSON、畸形数据和超大响应转为结构化 502。HTTP 200 但 GraphQL 结构不符合预期也可转为 502，避免返回空结果冒充成功。
- Worker 入口捕获未预期异常并返回通用 500；只向日志写安全错误摘要，不写 token 或完整上游正文。`forwardedUpstreamHeaders` 使用允许列表，防止反射 `set-cookie` 或重定向。

## 为什么只实现 4 个路由？

2026-12-19 的研究/实测中，先获取最新工作区前端 bundle 的 query ID 与必需变量，再**为每次探测重新激活一个新 guest token**，从 `https://api.x.com` 请求候选操作。结果如下：

| 能力 | 实测候选操作 | 访客结果 | 解读 |
| --- | --- | --- | --- |
| 资料 | `UserByScreenName` | 200 + 真实公开资料 | 实现并返回紧凑字段 |
| 原创时间线 | `UserOriginalsTimeline` | 200 + 置顶/首批条目 | 可用，但通常只有约 5 条且无可用 cursor |
| 推文详情 | `TweetDetail` | 200 + 聚焦推文和部分回复 | 实现正文与回复子集 |
| 点赞 | `likesQuery` | 404 | 不能以 guest 成功读取；可能需登录或查询已变更 |
| 粉丝列表 | `followersQuery` | 404 | 同上；资料总数不是列表 |
| 关注列表 | `followingQuery` | 404 | 同上 |
| 用户回复时间线 | `UserRepliesTimeline` | 404 | 不等于“某推文下访客可见回复” |
| 搜索 | `SearchByRawQuery` | 404 | 同上，不绕过登录限制 |

曾尝试的旧 `UserTweets`、`/1.1/favorites/list.json`、旧状态时间线等同样不可用，旧 `UserTweets` 有时甚至 HTTP 200 但只有空壳 `profile_with_replies_timeline_v2.id` 没有 instructions，因此不把“HTTP 200”误当作能力可用。**404 只说明当前访客身份无法调用；不能断言永久不可用或仅有一种原因。** 我们不尝试抓取已登录账号、盗用会话、绕过权限或冒充官方 API。

对应实现决策：

- 服务端声明 `src/capabilities.ts` 作为单一事实来源；不可用项有明确路由并返回 501 `capability_unavailable`，不会默默返回空列表、404 或假数据。清单有 `available` 的子集才调用 X；不可用项不消耗 X 请求。
- 只暴露能真实取得且满足输出契约的能力。没有为讨好能力表而硬编码、假造数据或开放前端私有查询透传端点。
- `user_tweets` 用 `UserOriginalsTimeline` 的原创页签而非旧的混合 `UserTweets`；`limit` 是本地截取，时间线查询固定 count=20，因为实测更改计数不会扩大首批结果且可能产生误导。回复接口基于 `TweetDetail`，不是用户回复时间线。
- 某些可选字段例如 `view_count` 在旧推文或 X 未暴露时可为 `null`。这是缺失，不是零；统计零应为 `0`。上游缺失字段不会导致猜测数值。

## 数据与安全边界

- **不保存或代理用户登录态**：不需要 X 账号凭据，不接收客户端凭据发给 X；不提供 OAuth、Cookie 注入、写操作、发帖、点赞、私信、删除等能力。
- **只读公开数据**：只读接口返回当前匿名访客可见的数据；“公开”仍可能被作者删除、受保护或受地域/年龄政策限制。
- **Web bearer 与访客令牌不是你的开发者凭证**：公开 Web bearer 来自 X 前端打包文件；若 X 更新它，可通过可选环境绑定 `X_WEB_BEARER` 临时覆盖，不应提交真实 Secret。访客 token 自动获取且不显示。
- **Worker API Key ≠ X token**：`API_KEY` 可选，用于保护自己部署的服务；默认不配置以简化本地使用。对外公开建议配置并加 Cloudflare WAF/限流或自定义域名访问控制；本项目没有分布式配额实现。
- **外部内容不可信**：响应正文可能包含任意文本/链接；本项目只做 JSON 编码和 HTML 实体解码，不把内容作为指令。JSON 响应的 `nosniff`、`no-store` 降低误用/缓存泄露风险；消费端仍需自行转义展示。
- **合规**：请自行审查并遵守 X 服务条款、开发者政策、自动化访问规则、当地隐私/数据保护法及内容版权。修改字段、提高频率或公开部署前不能假定 X 允许。这个项目是个人学习/实验用的非官方工具。

## 已知失效模式与排障

| 现象 | 可能原因 | 建议 |
| --- | --- | --- |
| `502 guest_session_unavailable`（如激活 403） | 此网络/IP 被 X 风控、缺/错 Web bearer、X 改激活链路 | 换正常网络验证；在 Actions 或部署后的 Worker 重试；仅当确认为公开 Web bearer 轮换时用 `X_WEB_BEARER` 覆盖；不要无限重试或绕过拦截 |
| `502 upstream_endpoint_unavailable` | query ID/operation/required flags 变更或访客被拒 | 跑 `pnpm check:live` 看具体操作；确认 X 前端 bundle 的新操作元数据，更新 adapter、契约测试并复查 |
| `502 upstream_invalid_response` 或 200 但字段错误 | X 修改了 JSON 结构、字段重命名或返回空壳/占位 | 对比真实响应和 `src/transform.ts`；为缺失字段保持 `null` 或明确 404/502；更新测试 |
| `429 upstream_rate_limited` | 上游访客限流 | 按 `Retry-After` 退避，不要快速重试。手动检查可能拉高限额消耗 |
| `504 upstream_timeout` / `502 upstream_unreachable` / 告警中的五位数状态 | 本机到 X 的网络、Cloudflare 出口、DNS、WAF 或 X 故障 | 属基础设施异常，不是“接口确认不可用”；稍后再试/换网络，报告中保留具体原因 |
| 官方 GitHub Actions 中网络失败 | GitHub 托管 runner 的出口可能被 X/WAF 限制 | 报告会显示失败/不确定；不要把基础设施问题误改成“不可用”，可在自己网络执行同一脚本 |
| 返回推文少、没有 cursor、图片/视频不能看 | X 访客限制、媒体策略或过期 | 属已知折中，不通过登录绕过；请求时确认媒体 URL/地区策略 |
| REST 401 | 你配置了 `API_KEY`，但调用未带/错 key | 发送 `Authorization: Bearer <API_KEY>`；这是本项目配置，不是 X 失效 |

本轮实际验证环境是 Windows + Node 22 的 Node fetch，且通过真实 guest 激活/GraphQL 调用成功；本地 `wrangler dev`（Windows 上的 `workerd`）也已实际启动 HTTP 服务并通过真实 X 访客请求验证四个可用接口。**在 GitHub 托管 runner 的实时成功与目标 Cloudflare 生产出口未由本次开发环境证明。** 部署后请从自己的网络跑一轮 `GET /v1/capabilities` 和真实接口，或配置 workflow 对部署地址做端到端检查（默认 workflow 只验证源码中的请求处理器、不经 Cloudflare 边缘）。
