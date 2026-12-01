# 使用说明与数据字段字典

## 1. 项目定位

Github-Repo-Scan 是零运行时依赖的 Node.js ESM 工具：通过 GitHub GraphQL + REST 采集个人账号仓库，结合可选的本机 Git 对照，生成 `scan-data.json` 与单文件 `dashboard.html`。

- 运行环境：Node.js ≥ 18（CI 使用 Node 22）。
- 凭据：已登录的 `gh` CLI，或 `GH_TOKEN` / `GITHUB_TOKEN`。
- 可选流量：`SCAN_WITH_TRAFFIC=1`，需要 GitHub 仓库 push 权限。
- 项目没有 `package.json` 和独立构建步骤；`--render-only` 是渲染构建的等价物。

## 2. 目录职责树

```text
Github-Repo-Scan/
├─ scripts/
│  ├─ scan.mjs                 CLI 入口、参数预检、模式分派
│  ├─ server.mjs               127.0.0.1 本地服务与 API
│  ├─ scan-core.mjs            采集编排、本地匹配、汇总、脱敏落盘门面
│  ├─ github-fetch.mjs         gh / HTTPS 传输、重试、并发池
│  ├─ incremental-cache.mjs    增量缓存键与复用判定（纯函数）
│  ├─ cli-detect.mjs           本地文件与远程文件树的 CLI 三态检测
│  ├─ star-history.mjs         Star 历史与周增
│  ├─ audit-log.mjs            JSONL 审计与 HMAC
│  ├─ shared.mjs               仓根、配置、路径脱敏、CLI 参数
│  ├─ render-dashboard.mjs     HTML 模板与脚本注入
│  └─ modelscope.mjs           独立 ModelScope 余额取数与缓存
├─ assets/
│  ├─ dashboard-client.js      浏览器交互
│  └─ display-format.mjs       展示与健康分纯函数（服务端/浏览器同源）
├─ tests/                      离线 node:test 回归
├─ docs/                       边界、ADR、治理与本文
├─ hooks/                      pre-push 与编辑后验证
├─ .github/workflows/          Node 22 CI
├─ scan-config.json            本机配置（不入库）
├─ scan-data.json              扫描快照
├─ dashboard.html              由快照渲染的单文件面板
└─ scan-data-history.json      本地 Star 历史（不入库）
```

## 3. 关键入口与调用链

### CLI

```text
scripts/scan.mjs
  → resolveCliArgs()
  → collectData() / collectLocal() / mergeLocalSnapshot()
  → writeOutputs()
  → renderDashboard()
  → printSummary()
```

入口见 [`scripts/scan.mjs`](../scripts/scan.mjs)。

### 远程采集

```text
GraphQL 分页 listing
  → 计算 cacheKey + listing 指纹
  → 未变且 CI 检查新鲜：复用旧行
  → 变更/过期/失败：拉取 license、Actions、流量、提交、文件树
  → CLI 检测、配额、汇总
```

核心见 [`scripts/scan-core.mjs`](../scripts/scan-core.mjs)，缓存判定见 [`scripts/incremental-cache.mjs`](../scripts/incremental-cache.mjs)。

### 本地服务

```text
dashboard-client.js
  → /api/scan 或 /api/scan-local
  → server.mjs
  → 同一个 scan-core 采集/落盘链
  → /api/status 轮询
```

服务见 [`scripts/server.mjs`](../scripts/server.mjs)。

## 4. 命令与副作用

| 命令 | 触网 | 写入 |
|---|---|---|
| `node scripts/scan.mjs --help` | 否 | 否 |
| `node scripts/scan.mjs --render-only` | 否 | `dashboard.html` |
| `node scripts/scan.mjs --local-only` | 否 | `scan-data.json`、`dashboard.html`、审计日志 |
| `node scripts/scan.mjs [owner] --remote-only` | 是 | 上述产物 + Star 历史 |
| `node scripts/server.mjs --scan-on-start=off --no-open` | 启动本身否 | 视页面 API 调用而定 |
| `node --test` | 否 | 仅系统临时 fixture |
| `node --check scripts/scan-core.mjs` | 否 | 否 |
| `node scripts/modelscope.mjs` | 默认读缓存 | 通常否 |
| `node scripts/modelscope.mjs --refresh` | 是 | `modelscope-moli.json` |

常用启动方式：

```bash
node scripts/server.mjs --port 9000 --no-open
node scripts/server.mjs --scan-on-start=off --no-open
node scripts/scan.mjs --remote-only
node scripts/scan.mjs --local-only
node scripts/scan.mjs --render-only
node --test
```

## 5. 增量刷新与缓存键

每行仓库保存 `cacheKey`：

```text
v2|schema3|<owner 小写>|<repoUrl 小写且去尾斜杠>|traffic
v2|schema3|<owner 小写>|<repoUrl 小写且去尾斜杠>|no-traffic
```

复用条件：

1. `cacheKey` 完全一致；
2. listing 字段一致：推送时间、Star、Fork、Issue、PR、分支、Release、归档、可见性；
3. 上次无 `fetchErrors`；
4. CI 不在运行中；
5. `ciCheckedAt` 距当前时间不超过 30 分钟。

旧快照没有 `cacheKey` 或 `ciCheckedAt` 时自动深扫一次，不迁移、不删除旧数据。流量开关变化会改变缓存键，避免关闭采集后继续展示旧流量。

## 6. 数据字段字典

记号：`?` 表示可空或可能缺省；G=GraphQL，R=REST，L=本地 Git，D=派生，H=历史。

### 6.1 顶层

| 字段 | 类型 | 来源 | 说明 |
|---|---|---|---|
| `schema` | number | D | 当前为 `3` |
| `owner` | string? | G | 个人账号登录名 |
| `avatarUrl` | string | G | 账号头像 |
| `scannedAt` | ISO string? | D | 扫描完成时间；本地骨架可能为空 |
| `truncated` | boolean | D | listing 是否因上限截断 |
| `rate` | object? | R | GitHub core 配额：`limit/remaining/reset/used` |
| `totals` | object | D | 汇总指标 |
| `rows` | Row[] | G/R/L/D | 仓库主表 |
| `scanInfo` | object? | D | 本次扫描统计 |
| `localScan` | object? | L/D | 本地 Git 对照；未启用时为 `null` |
| `starWeekRef` | ISO string? | H | Star 周增基线时间 |

### 6.2 `totals`

| 字段 | 类型 | 说明 |
|---|---|---|
| `repos` / `totalRepos` | number | 已扫描数 / 账号总数 |
| `stars` / `forks` | number | Star、Fork 合计 |
| `openIssues` / `openPRs` | number | 开放 Issue、PR 合计 |
| `releases` | number | Release 合计 |
| `ciDone` / `ciOk` | number | 有 CI 终态数 / 通过数 |
| `sizeTotal` | number | 磁盘占用合计，单位 KB |
| `localTotal` / `localMatched` / `localMissing` | number? | 本地总数 / 匹配 / 远程缺本地 |
| `localOnly` / `localDirty` / `localDiverged` | number? | 本地独有 / 脏工作区 / 分叉 |

### 6.3 `rows[]`

| 字段 | 类型 | 来源 | 说明 |
|---|---|---|---|
| `name` / `url` / `description` | string | G | 仓库名、URL、描述 |
| `visibility` | string | G | `PUBLIC` / `PRIVATE` / `INTERNAL` |
| `isArchived` / `isFork` | boolean | G | 归档、Fork |
| `createdAt` / `pushedAt` | ISO string | G | 创建、最近推送 |
| `stars` / `forks` / `size` | number | G | Star、Fork、KB |
| `openIssues` / `openPRs` | number | G | 开放 Issue、PR |
| `branches` | number | G | 远程分支总数 |
| `branchNames` | string[] | G | 远程分支名；当前 listing 最多前 100 个 |
| `defaultBranch` | string | G | 默认分支 |
| `license` / `licenseUrl` | string? | G/R | 许可证与链接 |
| `releases` | number | G | Release 总数 |
| `latestRelease` | object? | G | `{tag,name?,publishedAt?,url}` |
| `language` / `langColor` | string? | G/D | 主语言与展示颜色 |
| `ci` | object | R/D | 见下 |
| `traffic` | object? | R | `{views,viewUniques,clones,cloneUniques}`；未采集为 `null` |
| `lastCommit` | object? | R | `{sha,message,at?,url?,files,fileCount}` |
| `cli` | object? | R/L/D | `{state:CLI|脚本集|无,detail?,src:local|remote}` |
| `local` | object? | L/D | 匹配到的本地仓库摘要 |
| `starWeek` | number? | H/D | 近 7 天 Star 增量 |
| `fetchErrors` | string[]? | R | 字段级失败标记；存在即禁止复用 |
| `cacheKey` | string | D | 增量缓存命名空间键 |
| `ciCheckedAt` | ISO string? | D | 最近一次成功检查 Actions 的时间 |

`ci` 字段：

| 字段 | 类型 | 说明 |
|---|---|---|
| `state` / `cls` | string | 展示文案与 `ok/fail/running/none` |
| `workflow` / `ref` / `url` | string? | 工作流、分支/标签、运行链接 |
| `ranAt` | ISO string? | 最近运行创建时间 |
| `trend` | object[] | 旧到新：`{s,c?,at}` |

### 6.4 `localScan`

| 字段 | 类型 | 说明 |
|---|---|---|
| `scannedAt` | ISO string | 本地扫描时间 |
| `roots` | string[] | 扫描根目录；快照中可能已脱敏为 `~/...` |
| `depth` / `count` | number | 深度、仓库数 |
| `filteredOut` | number? | 因 owner 过滤掉的数量 |
| `matched` / `localOnlyCount` | number? | 匹配数、本地独有数 |
| `repos` | object[] | 本地仓库详情 |

`localScan.repos[]` 主要字段：`path/name/remoteUrl/remotes/github/branch/upstream/head/lastCommitAt/localBranches/remoteBranches/dirty/dirtyCount/ahead/behind/bare/error/matched/matchType/matchedRepo`。

### 6.5 `scanInfo`

| 字段 | 类型 | 说明 |
|---|---|---|
| `mode` | string | `full` / `incremental` / `reuse` |
| `total` | number | 本次 listing 仓库数 |
| `deepScanned` | number | 深度请求仓库数 |
| `reused` | number | 复用仓库数 |
| `fetchErrorRows` | number? | 含字段失败的行数；旧快照可能缺省 |
| `full` | boolean | 是否强制全量 |
| `durationMs` | number | 本次耗时 |

## 7. 凭据与产物边界

- GitHub token 只从 `gh` keyring 或环境变量读取，不主动写入磁盘。
- 不要把 token 放进 Git remote URL；当前版本尚未清理 remote URL 中的 userinfo。
- `scan-data.json` 可能包含私有仓库元数据与本地路径；对外分享或提交前需确认快照内容。
- ModelScope 支持环境变量 Bearer，不建议把 token 写入 `scan-config.json`。
