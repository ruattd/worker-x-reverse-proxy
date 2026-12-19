# worker-x-reverse-proxy

> [!IMPORTANT]
> **这是 Vibe coding 产物，仅供学习、个人实验和非关键用途。** 代码按公开可见的行为编写并经过自动化测试，但未经长期生产验证；请自行审查后再部署和使用。

用 **Cloudflare Workers + pnpm + Wrangler** 实现的只读 REST API。Worker 以匿名 **guest** 身份访问 X 网页端内部使用的接口，返回整理后的账号资料、近期推文和单条推文信息。

**不需要 X 官方开发者 Bearer Token，也不需要你的 X 账号密码或 Cookie。**

## 当前能做什么

| 你想获取的信息 | REST 接口 | 当前状态 |
| --- | --- | --- |
| 某个公开账号的资料、简介、头像、粉丝/关注总数 | `GET /v1/users/:username` | ✅ 可用 |
| 某个账号的近期原创推文（首批，可能含置顶） | `GET /v1/users/:username/tweets?limit=20` | ✅ 可用，数量有限 |
| 单条推文的内容、作者、媒体/引用等 | `GET /v1/tweets/:id` | ✅ 可用 |
| 单条推文下 X 向访客展示的部分回复 | `GET /v1/tweets/:id/replies` | ✅ 可用，仅展示子集 |
| 点赞、粉丝列表、关注列表、用户回复时间线、搜索 | 见 `/v1/capabilities` | ⛔ 当前访客不可用，明确返回 `501` |

**先说清楚限制：** 这不是完整的历史抓取器。访客时间线实测只返回少量推文（常见为 5 条左右），不保证完整历史，也不支持翻页；`limit` 只截取 X 已经返回的内容，不会绕过上游限制。点赞、关注列表和搜索等接口，在访客令牌有效且全新时仍返回 `404`，因此本项目不把它们伪装成可用功能。

这是一个非官方封装，依赖 X 网页端会变化的内部查询标识和响应格式，**随时可能失效**；它不是 X 官方 API 的替代品。请仅用于公开数据，遵守 [X 的服务条款](https://x.com/en/tos) 和适用法律，不要滥用或高频轮询。

## 快速开始

需要 **Node.js ≥ 22.19** 和 **pnpm 11**。

```bash
pnpm install
pnpm dev
```

默认监听 `http://localhost:8787`。不需要创建 `.env` 或填写任何 token，即可尝试：

```bash
curl http://localhost:8787/healthz
curl http://localhost:8787/v1/capabilities
curl http://localhost:8787/v1/users/XDevelopers
curl "http://localhost:8787/v1/users/XDevelopers/tweets?limit=2"
curl http://localhost:8787/v1/tweets/20
curl http://localhost:8787/v1/tweets/2125663835251945846/replies
```

如果你的网络环境无法直接访问 X，本项目的访客激活或上游查询可能失败；Worker 部署到 Cloudflare 后仍受当地网络和 X 的反滥用策略影响。

## 部署

```bash
pnpm exec wrangler login
pnpm deploy
```

部署前建议为你的 REST API 设置一个自己的访问密钥（**不是** X token），否则任何知道 Worker 地址的人都可以借用 Worker 发起访客请求：

```bash
pnpm exec wrangler secret put API_KEY
```

设置后，调用 REST 接口时加上 `Authorization: Bearer <你的 API_KEY>`。`/`、`/healthz`、`/v1/capabilities` 保持公开。本地调试可把 `API_KEY` 写入 `.dev.vars`（参考 `.dev.vars.example`）；正常使用不需要设置任何 X 凭据。

```bash
curl -H "Authorization: Bearer $API_KEY" https://<你的-worker>.workers.dev/v1/users/XDevelopers
```

## 定期健康检查

[capability-check.yml](.github/workflows/capability-check.yml) 在推送和 PR 时运行离线测试与构建，并**每天 UTC 02:23**（北京时间 10:23）自动运行实时检查；也可在 Actions 页面手动触发。实时检查逐项请求真实 REST 接口并探测 X 访客行为，将“当前哪些接口可用、哪些不可用、依据是什么”的表格写入 **GitHub Actions Job Summary**，同时上传 JSON 和 Markdown 报告。检查失败时 Job 会标红，但摘要和证据仍会保留。

你也可以在本地运行；实时检查不需要配置任何 Secret：

```bash
pnpm test          # 离线契约测试，不访问 X
pnpm test:worker   # 在本地 workerd 中验证 Worker 入口
pnpm check:live    # 真实 X 访客检查，写入 .artifacts/ 并输出摘要
```

## 更多文档

- [REST API 参考](docs/api.md)：请求、响应字段、错误码、分页/历史限制
- **查看最新检查结果**：推送到 GitHub 后，打开仓库的 **Actions → Capability checks → 最近一次 Live X guest capability report**，在 **Summary** 中查看当前可用/不可用清单、HTTP 状态和失败原因
- [架构与工作原理](docs/architecture.md)：guest 令牌、内部 GraphQL、缓存和安全边界
- [开发与测试](docs/development.md)：命令、测试分层、工作流维护和排障

*AI 辅助生成的内容可能包含错误。重要变更请先阅读代码和测试，并保留真实的检查报告作为判断依据。*
