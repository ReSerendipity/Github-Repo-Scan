# REVISION_LOG（自进化修订记录）

> 本文件由自进化协议维护：每次更新根 `AGENTS.md` 后追加一行，不删不改历史行。
> 路径优先 `local/agents/REVISION_LOG.md`；存量 `docs/agents/REVISION_LOG.md` 视为历史分片。
> 顶部「自进化版本」必须与最后一行版本对应；有 `scripts/check_revision_log.py` 的仓继续用机械闸。

| 自进化版本 | 日期 | 触发原因 | 更新内容摘要 | 对应项目版本 | 已校验 |
| :---: | ---------- | --- | --- | :---: | :-: |
| v1.0 | YYYY-MM-DD | 初始化台账 | 建立 GOTCHAS / REVISION_LOG 标准表头 | 当前版本 | — |
| v1.1 | 2026-11-01 | 同步治理 §17 自主收口条款（ADR-0015） | 根 AGENTS.md §6 增「提交 / 推送 / 合并 / CI 监控在任务结尾自主完成，不询问用户」一行 | — | ✅ |
| v1.2 | 2026-11-08 | 债 #9 逐域外提收官（D3/D7/D9 迁出 scan-core，815→689 行） | §5「结构」行补 `github-fetch.mjs`/`cli-detect.mjs`/`star-history.mjs`/`audit-log.mjs` 四个外提模块与 scan-core 现体量；§3 边界挂钩段落复核无需改字（它引用 `docs/module-boundaries.md` 而非行数） | — | ✅ |
| v1.3 | 2026-11-28 | D4 增量缓存判定外提为 `scripts/incremental-cache.mjs` | §4 核心模块清单纳入 `incremental-cache.mjs`；§5 结构补该模块并将 scan-core 体量更新为 687 行 | — | ✅ |
| v1.4 | 2027-01-01 | D6 治理整改：AGENTS 定位与 desired-state 对账 | §0 `lifecycle=maintenance`→`active`（desired-state 2026-11-21 起）；§3 红线由「maintenance 仓只修 bug」改为 active 口径；文首「最后更新」改 2027-01-01 | — | 本地自检 ✅ |
