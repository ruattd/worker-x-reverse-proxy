# 开发、测试与维护

## 环境准备

- Node.js ≥ 22.19（开发时 22.22.1）、pnpm 11（`packageManager` 固定 11.5.1）。
- `pnpm install` 后运行；不需要 Python/Java 或浏览器。
- `wrangler.jsonc` 指定 `compatibility_date` 为 `2026-12-16`；`package.json` 的 Wrangler、Vitest、Cloudflare plugin 和 TypeScript 版本由锁文件固定。升级前阅读 changelog 并重跑全套测试。

`.dev.vars.example` 只列出可选的 `API_KEY`（自己 Worker 的访问 key，建议对外启用）和 `X_WEB_BEARER`（仅在公开 Web bearer 轮换时覆盖）；不要求 `.dev.vars` 或任何 X 官方/账号凭据。

## 常用命令

| 命令 | 作用 |
| --- | --- |
| `pnpm dev` / `pnpm start` | 通过 `scripts/dev.mjs` 启动 `wrangler dev` 本地调试（默认 127.0.0.1:8787，需能启动 workerd）；传入 `--port 8788` 等 Wrangler 参数可改端口 |
| `pnpm typecheck` | 分别检查 Worker、测试及 Node 脚本 |
| `pnpm test` | 离线契约/单元测试（纯 Node，不访问真实 X，Node 快速线程池） |
| `pnpm test:watch` | 同上的监听模式 |
| `pnpm test:worker` | 用 Cloudflare Vitest plugin 启动本地 workerd，测试默认 export 与部署入口 |
| `pnpm test:live` | 实时契约测试，调用真实 `api.x.com`，同时写摘要报告 |
| `pnpm check:live [--report ...] [--summary ...]` | 实时能力检查并写 JSON/Markdown/可选 GitHub Step Summary；失败非零退出 |
| `pnpm build` | `wrangler deploy --dry-run --outdir dist`，不发布 |
| `pnpm deploy` | 真正部署到 Cloudflare（先 `wrangler login` 或设 `CLOUDFLARE_API_TOKEN`，不要提交 key） |

`Env` 绑定类型手写于 `src/env.ts`；本项目没有绑定 KV/D1/R2 等资源，不需要生成额外类型。

## 测试分层

### 1. 离线契约测试：`test/app.spec.ts`

通过 `createApp({ fetch: fake })` 注入脚本化网络边界，不连接真实 X、不需要 token；覆盖：

- 健康检查、能力发现、方法/路径/参数校验，不可用接口的明确 501 和不调用 X。
- 可选 `API_KEY` 的通过/拒绝、未授权不泄露，调用方认证头/Cookie/伪造 guest token 不会转发。
- visitor token 激活缓存、并发共享、TTL 刷新、401/403/404 刷新后一次重试、429 不重试、超时/断网/非 JSON/超大响应/异常结构。
- 真实 X Web 新结构的规范化：资料、计数、时间线置顶/去重/limit/空时间线、长推文、引用、回复、url/mention/hashtag/cashtag、图片/视频及变体、HTML 实体单次解码、错误结构映射。
- 上游响应头允许列表，秘密不出现在响应中。

`test/helpers/graphql-fixtures.ts` 是精简、可手审的输入样本，避免把真实用户的所有原始数据放进仓库。`scripts/lib/guest-probe.ts` 复用真实 Worker 路由和 transform 做在线检查，不自动把实时结果写成新的“通过”基准。

### 2. Worker 运行时测试：`test/worker.spec.ts`

`@cloudflare/vitest-plugin` 的 `cloudflareTest` 使用 `vitest.workers.config.mts`，在 `workerd` 中加载真实 Wrangler 配置和入口，验证默认 export 与 `SELF.fetch`。该测试故意只访问健康、能力表、本地校验和 501 路径，**不请求真实 X**，确保 CI 离线运行稳定。日常快速 `pnpm test` 不启动进程；若本地安全策略阻止创建子进程（例如 Windows 上 `spawn EPERM`），在允许启动本地运行时的正常终端执行 `pnpm test:worker`。在 GitHub `ubuntu-latest` runner 上按普通 pnpm 脚本运行。`pnpm dev` 在 Windows 会自动把运行时临时目录指向项目内被忽略的 `.wrangler/tmp`；运行 `pnpm test:worker` 若报 `workerd` 无法创建 `miniflare-CacheObject`，通常是 `TEMP/TMP` 指向不可写目录，把当前 PowerShell 的 `$env:TEMP` 和 `$env:TMP` 指到一个可写目录后再运行即可。

### 3. 实时能力测试：`pnpm test:live`

`test/live/capabilities.live.ts` 驱动 `runCapabilityChecks()`，遍历 `REST_CAPABILITIES` 中所有项，对真实上游逐项判定，并写入 `.artifacts/live-vitest-report.json` / `live-vitest-summary.md`。它与离线测试分开，网络抖动不会被离线套件误报为代码回归。

### 4. 报告脚本：`pnpm check:live`

先用 esbuild 把 Node 端的 `scripts/check-live.ts` 打成单文件（不需要联网安装 tsx），然后在 Node 运行：

1. 用真实 fetch 调 Worker 处理器的所有声明能力（可用项要求 200 且规范化结构有效；不可用项要求明确 501 + `capability_unavailable` 与匹配 ID）。
2. 不可用项另开**全新 guest token**，直接探测 X 的候选 GraphQL 查询，记录 operation、query ID、HTTP 状态、是否含 data。
3. 输出结构化 JSON（至少包含 `generated_at`、`overall`、`summary`、每项 `worker` 与 `upstream_probe`、`outcome`、`verdict`、`reason`）及 Markdown 摘要。
4. `GITHUB_STEP_SUMMARY` 存在时总是追加摘要（即使有失败）；同时写显式 JSON/Markdown 文件。遇到失败退出码非零，便于 Action 标红；脚本自身异常也尽力写失败摘要。

**判定表**

| 声明 | Worker 观察 | 原始访客探测 | 报告判定 | 退出 |
| --- | --- | --- | --- | --- |
| available | 真实经 Worker 200 且字段/类型/聚焦 ID 符合 | 无单独探测，200 即经此链路 | ✅ 可用 | 0 |
| unavailable | 501 + 正确 `capability_unavailable` | 新 guest 的 GraphQL 404 且无 data | ⛔ 确认不可用 | 0 |
| unavailable | 501 + 正确 code | GraphQL 200 且 data 非空 | 🟡 上游可能已可用，声明过时 | 1 |
| unavailable | 501 + 正确 code | 422（查询/变量变化）、429（限流）、网络/激活失败、5xx、非预期状态 | 🟡 探测不确定 | 1 |
| unavailable | 非预期状态或错误体 | 任意 | ❌ Worker 偏离声明 | 1 |
| available | 非 200 或结构无效/网络错误 | 无 | ❌ 未通过 | 1 |

**只有在先证明 worker 返回 501 且 raw guest GraphQL 为 404（无 data）时才写“确认不可用”。** 限流、网络错误和未证实的 4xx 不能冒充“不可用”。原始探测只是本轮观察，不代表永久结论。报告仅包含公开数据和 X 的 HTTP 状态/操作名，不包含完整响应或令牌。

本地生成报告：

```powershell
# PowerShell 示意；bash 用对应 export 即可
$env:GITHUB_STEP_SUMMARY = (Join-Path $PWD '.artifacts\step-summary.md')
pnpm check:live --report .artifacts\live-report.json --summary .artifacts\live-summary.md
Get-Content .artifacts\step-summary.md
```

默认输出位于 `.artifacts/`（Git 忽略）：`check-live.mjs` 为脚本包，`live-report.json`/`live-summary.md` 为一次运行的报告；`test:live` 另写 `live-vitest-*`，不会与 check:live 冲突。

## GitHub Actions 工作流

`.github/workflows/capability-check.yml`：

- 触发：push、pull_request、手动 `workflow_dispatch`、每日定时 `23 2 * * *`（UTC 02:23 = 北京时间 10:23；GitHub cron 可能因负载延迟）。
- `permissions: contents: read`，同分支并发组可取消旧运行；每个 job 10 分钟超时。
- `offline` job：锁文件安装 → 类型检查 → 离线单元测试 → workerd 运行时测试 → 干跑构建；push/PR 就会运行。
- `live-guest-capabilities` job：只在 `schedule` 或手动触发时运行，锁文件安装 → `pnpm check:live ...` → `if: always()` 上传报告 artifact（30 天）。不需要配置 Cloudflare 或 X Secrets。
- 在仓库 **Actions → 对应 workflow run → Summary** 查看 `GITHUB_STEP_SUMMARY`。失败时该 job 也会显示摘要及 evidence，且 artifact 仍上传（30 天，名称 `live-capability-report-<run_id>`）。
- **本次开发环境没有推送或真实触发 GitHub 托管 runner。** 所以本地已经验证脚本、YAML 和失败路径，但不能把本地通过描述成“GitHub 云上已跑通”。首次推送后检查 offline job，手动触发一次 live job 查看 runner 能否访问 X。

维护 Actions 版本时可改用 commit SHA 固定第三方 action；当前为一个只读的最小工作流，不涉及发布 Secrets 或部署生产 Worker。

## 如何升级或调整能力

1. **先复现与定位**：`pnpm check:live` 看是激活、特定 operation 404、429、结构变化还是网络问题。不要盲目放宽判断或加无限重试。
2. **确认新契约**：若需要，检查当前 X Web 前端公开 bundle 的 operation 元数据、变量/features，并用**全新 guest token** 最小验证。不要使用账号 Cookie、密码或提交抓取到的第三方私有数据。若上游已要求登录，不绕过，把它保留为 unavailable 并更新说明。
3. **修改隔离层**：`src/x-client.ts` 的 `X_WEB_OPERATIONS`/flags/headers；`src/transform.ts` 只保留稳定规范化字段，缺失保持 `null`。若新增可用端点，需同时添加 adapter、transform、路由映射与合理输出 schema。
4. **更新单一矩阵**：`src/capabilities.ts` 的 `status/note`。如果原来是 unavailable，补上 adapter 与离线契约；如果是 available 新失效，可改为 unavailable 并保留明确 501，不要返回伪成功。`scripts/lib/guest-probe.ts` 只用于声明不可用的候选原始探测；**新增不可用声明必须配一个 raw probe**，否则检查脚本整体报错；可用声明必须有对应的真实 Worker 校验。
5. **更新测试**：离线 fixture/契约、实时矩阵（自动按 `REST_CAPABILITIES` 生成）与本 README/文档。不要仅通过删除失败断言让 CI 变绿。
6. **本地验证**：`pnpm typecheck && pnpm test && pnpm test:worker && pnpm build && pnpm check:live`（Windows/PowerShell 分开 `$LASTEXITCODE` 或逐条执行；需正常本地进程/网络权限）。只有希望提交/发布时才 commit 或 deploy。
7. **长期**：重新部署，观察每日摘要是否由绿变红。历史报告只是历史状态；外部接口可能随时变更。

## 常见开发问题

- **Windows 下 Wrangler/Vitest 报 `spawn EPERM`**：通常在受限安全沙箱中发生，非接口失败。请在能启动 `workerd` 的普通终端中运行；不要为此关闭系统安全功能。纯 Node 离线套件已用 `threads` 池避免这个问题。
- **pnpm 没安装/链接可执行文件**：按项目锁文件安装，`pnpm install --frozen-lockfile` 应成功；若 pnpm store 路径或文件权限异常，使用自己可写的 store。保留 `pnpm-workspace.yaml` 的 `allowBuilds: esbuild/workerd`，否则运行时可能缺二进制。
- **PowerShell 环境变量**：`$env:API_KEY='…'` 仅当前进程；不要把真实 key/token 写进源码、JSON 报告、fixture、提交或截图。
- **Wrangler 配置校验**：`pnpm build` 干跑验证 bundle/config，不需要 Cloudflare 凭据；真正 `deploy` 需自己的账号且不在 CI 中执行。
- **不要直接把原生全局 `fetch` 存到实例属性再以 `this.fetchImpl(...)` 调用**：Node 的 fetch 容忍这种 receiver，但 `workerd` 会报非法调用，被适配器统一转成 `upstream_unreachable`。`src/x-client.ts` 默认用闭包包装 fetch，离线回归测试验证 receiver 是全局对象；若为测试传入自定义 `fetch`，同样应使用闭包/箭头函数，不要直接把裸全局 fetch 存为属性。
- **用真实 payload 查规范化偏差**：可在本地临时截取公开响应，用 Node/Vitest 调 `normalize*` 对比；不要永久保存访客 cookie/token 或提交用户隐私正文。
