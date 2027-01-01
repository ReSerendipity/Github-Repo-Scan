// 冒烟测试：node --test
import { test } from "node:test";
import assert from "node:assert/strict";
import { ciStateOf, relTime, esc, fullTime, renderDashboard, scoreOf, gradeOf, applyJq, parseRemoteUrl, findGitRepos, matchLocalToRemote, applyLocalTotals, fmtSize, computeStarWeek, repoCacheKey, repoUnchanged, gitInfoFor, manifestCliDetail, classifyCli, detectCliLocal, detectCliRemote, ownerOnlyEnabled, maskLocalPath, unmaskLocalPath, appendAudit, loadAuditRows } from "../scripts/scan-core.mjs";
import * as displayFormat from "../assets/display-format.mjs";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, unlinkSync } from "node:fs";
import { createHmac } from "node:crypto";
import { tmpdir, homedir } from "node:os";
import { join } from "node:path";
import vm from "node:vm";

test("ciStateOf：无运行记录", () => {
  const s = ciStateOf(null);
  assert.equal(s.label, "无 CI 记录");
  assert.equal(s.cls, "none");
});

test("ciStateOf：状态映射", () => {
  assert.equal(ciStateOf({ status: "completed", conclusion: "success" }).cls, "ok");
  assert.equal(ciStateOf({ status: "completed", conclusion: "failure" }).cls, "fail");
  assert.equal(ciStateOf({ status: "completed", conclusion: "timed_out" }).cls, "fail");
  assert.equal(ciStateOf({ status: "in_progress", conclusion: null }).cls, "running");
  assert.equal(ciStateOf({ status: "queued", conclusion: null }).cls, "running");
  assert.equal(ciStateOf({ status: "completed", conclusion: "cancelled" }).label, "已取消");
  assert.equal(ciStateOf({ status: "completed", conclusion: "skipped" }).label, "跳过");
  assert.equal(ciStateOf({ status: "completed", conclusion: "whatever" }).label, "未知");
});

test("relTime：相对时间分档", () => {
  const now = Date.now();
  assert.equal(relTime(new Date(now - 2 * 86400000).toISOString()), "2 天前");
  assert.equal(relTime(new Date(now - 40 * 86400000).toISOString()), "1 个月前");
  assert.equal(relTime(new Date(now - 400 * 86400000).toISOString()), "1.1 年前");
  assert.equal(relTime(null), "—");
});

test("fullTime：固定按上海时区", () => {
  assert.ok(fullTime("2026-09-21T00:00:00Z").includes("2026/9/21"));
  assert.equal(fullTime(null), "—");
});

test("renderDashboard：内嵌数据、XSS 转义、浅色默认", () => {
  const data = {
    schema: 2,
    owner: "demo",
    avatarUrl: "",
    scannedAt: "2026-09-21T00:00:00Z",
    truncated: false,
    rate: { limit: 5000, remaining: 4999, reset: 1789999999 },
    totals: { repos: 1, totalRepos: 1, stars: 0, forks: 0, openIssues: 0, openPRs: 0, releases: 0, ciDone: 0, ciOk: 0 },
    rows: [
      {
        name: 'x</script><script>alert(1)</script>',
        url: "https://github.com/a/x",
        description: "<b>desc</b>",
        visibility: "PUBLIC",
        isArchived: false,
        isFork: false,
        createdAt: "2026-01-01T00:00:00Z",
        pushedAt: "2026-09-21T00:00:00Z",
        stars: 0,
        forks: 0,
        openIssues: 0,
        openPRs: 0,
        branches: 1,
        defaultBranch: "main",
        license: null,
        licenseUrl: null,
        releases: 0,
        latestRelease: null,
        ci: { state: "无 CI 记录", cls: "none", workflow: null, ref: null, ranAt: null, url: null, trend: [] },
        language: "Python",
        langColor: "#3572A5",
      },
    ],
  };
  const html = renderDashboard(data);
  assert.ok(html.includes('data-theme="light"'), "默认应为浅色");
  assert.ok(html.includes("__SCAN_DATA__"), "应内嵌数据");
  assert.ok(html.includes('th class="sortable"'), "应有排序表头");
  assert.ok(html.includes('id="q"'), "应有搜索框");
  // 内嵌 JSON 中的 < 必须转义为 \u003c：夹带的 </script> 不得以原样出现，
  // 全文只允许三处真实闭合标签（数据块 / 共享口径块 / 客户端块，后者由债 #11 的单一来源引入）
  assert.ok(html.includes("\\u003c"), "内嵌 JSON 的 < 应被 \\u003c 转义");
  assert.ok(!html.includes("<b>desc</b>"), "原始 HTML 不得原样出现");
  assert.ok(!html.includes("<script>alert(1)"), "夹带的 script 不得原样出现");
  assert.equal(html.match(/<\/script>/g).length, 3);
  // 配额/截断展示为客户端渲染：验证容器与内嵌配额数据
  assert.ok(html.includes('id="footExtra"'), "应有配额/截断展示容器");
  assert.ok(html.includes('"remaining":4999'), "内嵌数据应包含 API 配额");
});

test("scoreOf:健康分构成与归档折扣", () => {
  const now = Date.now();
  const healthy = {
    pushedAt: new Date(now - 2 * 86400000).toISOString(),
    openIssues: 0,
    releases: 3,
    latestRelease: { publishedAt: new Date(now - 10 * 86400000).toISOString() },
    ci: { cls: "ok", trend: [{ c: "success" }, { c: "success" }, { c: "success" }] },
  };
  assert.equal(scoreOf(healthy), 100);
  assert.deepEqual(gradeOf(100), { g: "A", cls: "ok" });
  assert.deepEqual(gradeOf(72), { g: "B", cls: "info" });
  assert.deepEqual(gradeOf(55), { g: "C", cls: "warn" });
  assert.deepEqual(gradeOf(30), { g: "D", cls: "fail" });
  const dead = { pushedAt: new Date(now - 400 * 86400000).toISOString(), openIssues: 40, releases: 0, latestRelease: null, ci: { cls: "fail", trend: [] } };
  const deadScore = scoreOf(dead);
  assert.ok(deadScore < 30);
  assert.equal(scoreOf({ ...dead, isArchived: true }), Math.round(deadScore * 0.7), "归档仓应打七折");
});

test("renderDashboard:健康分/流量/视图控件就位", () => {
  const data = { schema: 2, owner: "demo", avatarUrl: "", scannedAt: "2026-09-21T00:00:00Z", truncated: false, rate: null,
    totals: { repos: 0, totalRepos: 0, stars: 0, forks: 0, openIssues: 0, openPRs: 0, releases: 0, ciDone: 0, ciOk: 0 }, rows: [] };
  const html = renderDashboard(data);
  assert.ok(html.includes('data-key="score"'), "应有健康分表头");
  assert.ok(html.includes('data-key="traffic"'), "应有流量表头");
  assert.ok(html.includes('id="fView"'), "应有视图下拉");
  assert.ok(!html.includes('colspan="10"'), "列数扩展后不应残留 10 列占位");
});

test("applyJq:直连兜底的极简点路径", () => {
  assert.equal(applyJq({ login: "x" }, ".login"), "x");
  assert.deepEqual(applyJq({ resources: { core: { remaining: 5 } } }, ".resources.core"), { remaining: 5 });
  assert.equal(applyJq({}, ".a.b"), undefined);
});

test("parseRemoteUrl:https/ssh/scp 与非 GitHub", () => {
  assert.deepEqual(parseRemoteUrl("https://github.com/Me/My.Repo.git"), { host: "github.com", owner: "Me", repo: "My.Repo", isGitHub: true });
  assert.deepEqual(parseRemoteUrl("git@github.com:me/repo.git"), { host: "github.com", owner: "me", repo: "repo", isGitHub: true });
  assert.deepEqual(parseRemoteUrl("ssh://git@github.com/me/repo/"), { host: "github.com", owner: "me", repo: "repo", isGitHub: true });
  assert.equal(parseRemoteUrl("https://github.com/u/repo.github.io.git").repo, "repo.github.io");
  assert.equal(parseRemoteUrl("https://gitlab.com/g/r.git").isGitHub, false);
  assert.equal(parseRemoteUrl("not a url"), null);
  assert.equal(parseRemoteUrl(null), null);
});

test("findGitRepos:深度、剪枝与去重", () => {
  const base = mkdtempSync(join(tmpdir(), "grs-test-"));
  try {
    mkdirSync(join(base, "a", "repo1", ".git"), { recursive: true });
    mkdirSync(join(base, "a", "sub", "repo2", ".git"), { recursive: true });
    mkdirSync(join(base, "a", "node_modules", "evil", ".git"), { recursive: true });
    mkdirSync(join(base, "b", "deep", "d2", "d3", "d4", "repo3", ".git"), { recursive: true });
    mkdirSync(join(base, "b", ".hidden", "repo4", ".git"), { recursive: true });
    const found = findGitRepos([base], 4);
    const names = found.map((p) => p.slice(base.length + 1));
    assert.ok(names.includes(join("a", "repo1")));
    assert.ok(names.includes(join("a", "sub", "repo2")));
    assert.ok(!names.some((p) => p.includes("node_modules")), "node_modules 应被剪枝");
    assert.ok(!names.some((p) => p.includes("repo3")), "超出深度不应找到");
    assert.ok(!names.some((p) => p.includes("hidden")), "隐藏目录应被剪枝");
    const twice = findGitRepos([base, base], 4);
    assert.equal(twice.length, found.length, "重复根不应产生重复结果");
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("matchLocalToRemote:owner/repo 精准、按名兜底与本地独有", () => {
  const data = { rows: [
    { name: "a", url: "https://github.com/me/a" },
    { name: "b", url: "https://github.com/me/b" },
    { name: "dup", url: "https://github.com/me/dup" },
    { name: "dup", url: "https://github.com/me/dup2" },
  ] };
  const ls = { repos: [
    { name: "a", path: "P1", github: { owner: "me", repo: "a", isGitHub: true }, dirty: true, dirtyCount: 2, ahead: 1, behind: null },
    { name: "b", path: "P2", github: { owner: "other", repo: "b", isGitHub: true } },
    { name: "dup", path: "P3", github: { owner: "x", repo: "dup", isGitHub: true } },
    { name: "orphan", path: "P4", github: null, remoteUrl: null },
  ] };
  const res = matchLocalToRemote(data, ls);
  assert.equal(res.matched, 2);
  assert.equal(data.rows[0].local.path, "P1");
  assert.equal(data.rows[0].local.dirty, true);
  assert.equal(data.rows[1].local.path, "P2", "owner 不同时按唯一同名兜底");
  assert.equal(data.rows[2].local, null, "同名多候选不应乱配");
  assert.equal(ls.repos[2].matchType, "ambiguous");
  assert.equal(ls.localOnlyCount, 2);
  assert.equal(ls.matched, 2);
});

test("matchLocalToRemote:ownerOnly 只保留本账号仓库，默认不过滤", () => {
  const data = { owner: "me", rows: [
    { name: "a", url: "https://github.com/me/a" },
  ] };
  const ls = { repos: [
    { name: "a", path: "P1", github: { owner: "me", repo: "a", isGitHub: true } },
    { name: "third", path: "P2", github: { owner: "someoneelse", repo: "third", isGitHub: true } },
    { name: "orphan", path: "P3", github: null, remoteUrl: null },
  ] };
  const res = matchLocalToRemote(data, ls, { ownerOnly: true });
  assert.equal(ls.repos.length, 1, "只剩本账号仓库");
  assert.equal(ls.repos[0].name, "a");
  assert.equal(ls.count, 1);
  assert.equal(ls.matched, 1);
  assert.equal(ls.localOnlyCount, 0);
  assert.equal(ls.filteredOut, 2);
  assert.equal(res.matched, 1);
  // 未开启 ownerOnly 时保持既有行为（第三方克隆仍进「本地独有」）
  const ls2 = { repos: [{ name: "y", path: "P", github: { owner: "other", repo: "y", isGitHub: true } }] };
  const d2 = { owner: "me", rows: [{ name: "x", url: "https://github.com/me/x" }] };
  matchLocalToRemote(d2, ls2);
  assert.equal(ls2.repos.length, 1, "默认不过滤");
  assert.equal(ls2.localOnlyCount, 1);
  assert.equal(ls2.filteredOut, undefined);
});

test("ownerOnlyEnabled:默认开启，仅显式 false 才关闭", () => {
  assert.equal(ownerOnlyEnabled({}), true, "配置缺省 → 默认开启");
  assert.equal(ownerOnlyEnabled(null), true, "无配置 → 默认开启");
  assert.equal(ownerOnlyEnabled(undefined), true);
  assert.equal(ownerOnlyEnabled({ localOwnerOnly: true }), true);
  assert.equal(ownerOnlyEnabled({ localOwnerOnly: false }), false, "显式 false → 关闭");
  assert.equal(ownerOnlyEnabled({ localOwnerOnly: 0 }), true, "非布尔假值不视为关闭");
});

test("applyLocalTotals:有/无本地扫描", () => {
  const d1 = { rows: [{ local: { path: "p" } }, { local: null }], localScan: { count: 2, matched: 1, localOnlyCount: 1, repos: [{ dirty: true }, { dirty: false, ahead: 2, behind: 0 }] }, totals: {} };
  applyLocalTotals(d1);
  assert.equal(d1.totals.localTotal, 2);
  assert.equal(d1.totals.localMatched, 1);
  assert.equal(d1.totals.localMissing, 1);
  assert.equal(d1.totals.localDirty, 1);
  assert.equal(d1.totals.localDiverged, 1);
  const d2 = { rows: [], localScan: null, totals: {} };
  applyLocalTotals(d2);
  assert.equal(d2.totals.localTotal, null);
});

test("renderDashboard:本地对照列/模式切换/本地独有区块就位", () => {
  const data = { schema: 3, owner: "demo", avatarUrl: "", scannedAt: "2026-09-21T00:00:00Z", truncated: false, rate: null,
    totals: { repos: 0, totalRepos: 0, stars: 0, forks: 0, openIssues: 0, openPRs: 0, releases: 0, ciDone: 0, ciOk: 0, localTotal: 0, localMatched: 0, localMissing: 0, localOnly: 0, localDirty: 0, localDiverged: 0 },
    rows: [],
    localScan: { scannedAt: "2026-09-22T00:00:00Z", roots: ["C:\\x"], depth: 4, count: 0, matched: 0, localOnlyCount: 0, repos: [] } };
  const html = renderDashboard(data);
  assert.ok(html.includes('data-key="local"'), "应有本地列表头");
  assert.ok(html.includes('id="localOnlyBox"'), "应有本地独有区块");
  assert.ok(html.includes('id="scanLocalBtn"'), "应有仅扫本地按钮");
  assert.ok(html.includes('id="modeLocal"'), "应有模式切换");
  assert.ok(html.includes('id="cfgBtn"'), "应有本地目录设置");
  assert.ok(html.includes('id="csvBtn"'), "应有导出 CSV 按钮");
  assert.ok(html.includes('data-key="visibility"'), "应有可见性表头");
  assert.ok(html.includes('data-key="size"'), "应有大小表头");
  assert.ok(html.includes('data-key="files"'), "应有最近变更表头");
  assert.ok(html.includes('id="cloneBtn"'), "应有复制 clone 按钮");
  assert.ok(html.includes('id="alertBox"'), "应有聚合视图面板");
  assert.ok(html.includes('id="langBox"'), "应有语言分布面板");
  assert.ok(html.includes('id="rankBox"'), "应有排行榜面板");
  assert.ok(html.includes('id="archivedBox"'), "应有归档仓库分区");
  assert.ok(html.includes('rank-metric'), "排行榜应支持指标切换");
  assert.ok(html.includes('value="archived"'), "应有仅归档筛选选项");
  assert.ok(html.includes('data-key="createdAt"'), "应有创建时间表头");
  assert.ok(html.includes('colspan="17"'), "列数应为 17");
  assert.ok(!html.includes('colspan="16"'), "不应残留 16 列占位");
});

test("renderDashboard:可见性/大小/最近变更 已接入模板与脚本", () => {
  const data = {
    schema: 3, owner: "demo", avatarUrl: "", scannedAt: "2026-09-21T00:00:00Z", truncated: false, rate: null,
    totals: { repos: 2, totalRepos: 2, stars: 0, forks: 0, openIssues: 0, openPRs: 0, releases: 0, ciDone: 0, ciOk: 0, sizeTotal: 2048 },
    rows: [
      { name: "pub-repo", url: "u", description: "d", visibility: "PUBLIC", isArchived: false, isFork: false, createdAt: "2026-01-01T00:00:00Z", pushedAt: "2026-09-21T00:00:00Z", stars: 0, forks: 0, size: 1024, openIssues: 0, openPRs: 0, branches: 1, defaultBranch: "main", license: null, licenseUrl: null, releases: 0, latestRelease: null, ci: { state: "无 CI 记录", cls: "none", workflow: null, ref: null, ranAt: null, url: null, trend: [] }, language: "Python", langColor: "#3572A5", lastCommit: null },
      { name: "priv-repo", url: "u", description: "d", visibility: "PRIVATE", isArchived: false, isFork: false, createdAt: "2026-01-01T00:00:00Z", pushedAt: "2026-09-21T00:00:00Z", stars: 0, forks: 0, size: 1024, openIssues: 0, openPRs: 0, branches: 1, defaultBranch: "main", license: null, licenseUrl: null, releases: 0, latestRelease: null, ci: { state: "无 CI 记录", cls: "none", workflow: null, ref: null, ranAt: null, url: null, trend: [] }, language: "Go", langColor: "#00ADD8", lastCommit: null },
    ],
  };
  const html = renderDashboard(data);
  // 行级内容由前端 JS 渲染，静态模板里只含 thead / 控件 / 脚本；这里校验功能已正确接线
  assert.ok(html.includes('data-key="visibility"'), "应有可见性表头");
  assert.ok(html.includes('data-key="size"'), "应有大小表头");
  assert.ok(html.includes('data-key="files"'), "应有最近变更表头");
  assert.ok(html.includes('id="csvBtn"'), "应有导出 CSV 按钮");
  assert.ok(html.includes('id="fNoArchived"'), "应有隐藏归档复选框");
  assert.ok(html.includes('id="fAutoScanStart"'), "应有启动前扫描复选框");
  assert.ok(html.includes(".scorebar"), "样式中应定义健康分进度条");
  assert.ok(html.includes("visibilityCell") && html.includes("sizeCell") && html.includes("filesCell"), "脚本应含新单元格渲染函数");
  assert.ok(html.includes("exportCsv") && html.includes("fmtSize"), "脚本应含导出与大小格式化函数");
  // fmtSize 已提升为模块级导出函数，可直接单测
  assert.equal(fmtSize(0), "—");
  assert.equal(fmtSize(512), "512 KB");
  assert.equal(fmtSize(1024), "1.0 MB");
  assert.equal(fmtSize(2048), "2.0 MB");
  assert.equal(fmtSize(1048576), "1.00 GB");
});

test("computeStarWeek：基于历史快照计算近 7 天 Star 增量", () => {
  const now = "2026-09-23T00:00:00Z";
  const weekAgo = "2026-09-15T00:00:00Z";
  const data = {
    scannedAt: now,
    rows: [
      { name: "a", stars: 120 },
      { name: "b", stars: 50 },
      { name: "c", stars: 10 },
    ],
  };
  const hist = [
    { t: weekAgo, repos: { a: 100, b: 55, c: 10 } },
    { t: "2026-09-20T00:00:00Z", repos: { a: 110, b: 52, c: 10 } },
  ];
  computeStarWeek(data, hist);
  assert.equal(data.starWeekRef, weekAgo, "应取 7 天前的快照作基准");
  assert.equal(data.rows[0].starWeek, 20, "120 - 100 = +20");
  assert.equal(data.rows[1].starWeek, -5, "50 - 55 = -5");
  assert.equal(data.rows[2].starWeek, 0, "10 - 10 = 0");
});

test("computeStarWeek：历史不足 6 天应返回 null（不编造数据）", () => {
  const data = { scannedAt: "2026-09-23T00:00:00Z", rows: [{ name: "a", stars: 10 }] };
  const hist = [{ t: "2026-09-22T00:00:00Z", repos: { a: 5 } }]; // 仅 1 天前
  computeStarWeek(data, hist);
  assert.equal(data.rows[0].starWeek, null);
  assert.equal(data.starWeekRef, null);
});

test("computeStarWeek：无历史应返回 null", () => {
  const data = { scannedAt: "2026-09-23T00:00:00Z", rows: [{ name: "a", stars: 10 }] };
  computeStarWeek(data, []);
  assert.equal(data.rows[0].starWeek, null);
  assert.equal(data.starWeekRef, null);
});

test("renderDashboard：内嵌客户端脚本必须是合法 JS（防模板字面量转义泄漏）", () => {
  // 关键回归：renderDashboard 用模板字面量拼 HTML，客户端脚本里的 \n \r \s 等
  // 会被外层模板「吃掉」（\n→真换行、\s→s），导致整个 <script> 语法错误、页面永久卡在「正在载入…」。
  const data = {
    schema: 3, owner: "demo", avatarUrl: "", scannedAt: "2026-09-21T00:00:00Z", truncated: false, rate: null,
    totals: { repos: 1, totalRepos: 1, stars: 5, forks: 1, openIssues: 0, openPRs: 0, releases: 0, ciDone: 0, ciOk: 0, sizeTotal: 1024 },
    rows: [{
      name: "demo-repo", url: "https://github.com/demo/demo-repo", description: "含逗号,引号\"与反斜杠\\的仓库",
      visibility: "PUBLIC", isArchived: false, isFork: false, createdAt: "2026-01-01T00:00:00Z", pushedAt: "2026-09-21T00:00:00Z",
      stars: 5, starWeek: 2, forks: 1, size: 1024, openIssues: 0, openPRs: 0, branches: 1, defaultBranch: "main",
      license: "MIT", licenseUrl: "u", releases: 0, latestRelease: null,
      ci: { state: "无 CI 记录", cls: "none", workflow: null, ref: null, ranAt: null, url: null, trend: [] },
      language: "Python", langColor: "#3572A5", lastCommit: null,
    }],
  };
  const html = renderDashboard(data);
  const tags = html.match(/<script[^>]*>[\s\S]*?<\/script[^>]*>/gi) || [];
  assert.ok(tags.length >= 2, "应含数据块与客户端脚本两个 <script>");
  tags.forEach((s, i) => {
    assert.equal(s.slice(0, 8), "<script>", "脚本块应以无属性的 <script> 起始");
    assert.equal(s.slice(-9), "</script>", "脚本块应以纯 </script> 结束");
    const body = s.slice(8, -9);
    assert.doesNotThrow(() => new vm.Script(body, { filename: "block" + (i + 1) + ".js" }), "脚本块 " + (i + 1) + " 应语法合法");
  });
  const all = tags.map((s) => s.slice(8, -9)).join("\n");
  assert.equal(all.indexOf("\r"), -1, "客户端脚本不应含裸 CR 字符（模板转义泄漏）");
  assert.ok(all.includes("function localBranchCell"), "应定义 localBranchCell 渲染函数（本地分支列）");
  assert.ok(all.includes('/[",\\n\\r]/'), "csvCell 正则应保留 \\n \\r 转义");
  assert.ok(all.includes("/^[⚠\\s]+/"), "聚合筛选正则应保留 \\s 转义");
});

test("renderDashboard：客户端脚本不得调用未定义的服务端辅助函数", () => {
  // 曾被语法错误掩盖的隐藏坑：客户端脚本调用了模块级才有的 fmtSize() 等，运行时抛 ReferenceError
  const html = renderDashboard({
    schema: 3, owner: "demo", avatarUrl: "", scannedAt: null, truncated: false, rate: null,
    totals: { repos: 0, totalRepos: 0, stars: 0, forks: 0, openIssues: 0, openPRs: 0, releases: 0, ciDone: 0, ciOk: 0, sizeTotal: 0 },
    rows: [],
  });
  const tags = html.match(/<script[^>]*>[\s\S]*?<\/script[^>]*>/gi) || [];
  const client = tags[tags.length - 1].slice(8, -9);
  // 同一页面里先出现的脚本块（data、display-format）也在全局作用域，客户端可合法调用其中的函数（债 #11）
  const preamble = tags.slice(0, -1).map((s) => s.slice(8, -9)).join("\n");
  const scope = preamble + "\n" + client;
  const serverOnly = ["fmtSize", "esc", "relTime", "fullTime", "ciStateOf", "scoreOf", "gradeOf", "applyJq", "parseRemoteUrl", "findGitRepos", "matchLocalToRemote", "ownerOnlyEnabled", "applyLocalTotals", "computeStarWeek", "repoUnchanged", "collectData", "collectLocal", "mergeLocalSnapshot", "writeOutputs", "printSummary", "loadStarHistory", "recordStarHistory"];
  for (const name of serverOnly) {
    const at = client.indexOf(name + "(");
    if (at < 0) continue;
    if (/[A-Za-z0-9_$]/.test(client.charAt(at - 1) || " ")) continue; // 是更长标识符的一部分
    const defined = scope.indexOf("function " + name + "(") >= 0 || scope.indexOf("function " + name + " (") >= 0
      || scope.indexOf("var " + name + " =") >= 0 || scope.indexOf("var " + name + "=") >= 0
      || scope.indexOf("let " + name + " =") >= 0 || scope.indexOf("const " + name + " =") >= 0;
    assert.ok(defined, "客户端脚本调用了 " + name + "() 但未在页面脚本内定义（会抛 ReferenceError）");
  }
  // Star 周增长用独立类名 swtrend，避免与 CI 趋势点阵的 .trend 冲突
  assert.ok(client.indexOf("swtrend") >= 0, "Star 周增长应使用 swtrend 类名");
  assert.ok(html.indexOf(".swtrend") >= 0, "CSS 应定义 .swtrend");
});

test("renderDashboard:分支标注本地/远程（表头、单元格与样式）", () => {
  const data = {
    schema: 3, owner: "demo", avatarUrl: "", scannedAt: "2026-09-21T00:00:00Z", truncated: false, rate: null,
    totals: { repos: 1, totalRepos: 1, stars: 0, forks: 0, openIssues: 0, openPRs: 0, releases: 0, ciDone: 0, ciOk: 0,
      localTotal: 1, localMatched: 1, localMissing: 0, localOnly: 0, localDirty: 0, localDiverged: 0 },
    rows: [{
      name: "demo-repo", url: "https://github.com/demo/demo-repo", description: "d", visibility: "PUBLIC", isArchived: false, isFork: false,
      createdAt: "2026-01-01T00:00:00Z", pushedAt: "2026-09-21T00:00:00Z", stars: 0, forks: 0, size: 1024, openIssues: 0, openPRs: 0,
      branches: 3, defaultBranch: "main", license: null, licenseUrl: null, releases: 0, latestRelease: null,
      ci: { state: "无 CI 记录", cls: "none", workflow: null, ref: null, ranAt: null, url: null, trend: [] },
      language: "Python", langColor: "#3572A5", lastCommit: null,
      local: { path: "C:\\demo-repo", branch: "dev", upstream: "origin/dev", head: "abc1234", dirty: false, dirtyCount: 0, ahead: 0, behind: 0 },
    }],
    localScan: { scannedAt: "2026-09-22T00:00:00Z", roots: ["C:\\x"], depth: 4, count: 1, matched: 1, localOnlyCount: 0,
      repos: [{ name: "demo-repo", path: "C:\\demo-repo", branch: "dev", upstream: "origin/dev", head: "abc1234", github: { owner: "demo", repo: "demo-repo", isGitHub: true }, dirty: false, dirtyCount: 0, ahead: 0, behind: 0, matched: true }] },
  };
  const html = renderDashboard(data);
  // 静态表头：主表为 GitHub 远程分支，本地表头说明标注本地/远程
  assert.ok(html.includes(">远程分支<"), "主表分支列应改名「远程分支」");
  assert.ok(html.includes(">本地分支<"), "主表应新增「本地分支」列（替换近7天★）");
  assert.ok(html.includes('data-key="localBranch"'), "本地分支列应可排序");
  assert.ok(html.includes("分支（本地/远程）"), "本地仓库表分支列应说明标注本地/远程");
  // 客户端渲染函数：本地行 = 本地分支 + 远程跟踪分支（带标签）；主表远程分支 = 远程标签
  assert.ok(html.includes('class="branch-type loc"'), "本地分支应带 loc 标签");
  assert.ok(html.includes('class="branch-type rem"'), "远程分支应带 rem 标签");
  assert.ok(html.includes("本地分支 "), "本地对照列应显示「本地分支」前缀");
  assert.ok(html.includes("远程分支 "), "本地对照列应显示「远程分支」前缀");
  assert.ok(html.includes("upstream"), "客户端脚本应读取 upstream 字段");
  assert.ok(html.includes(".branch-type"), "CSS 应定义 .branch-type");
  assert.ok(html.includes("origin/"), "数据内嵌应含远程跟踪分支 origin/dev");
  // 视图适配：默认 125% 放大、打开即顶部、主表滚轮转横向滚动
  assert.ok(html.includes("zoom: 1.25"), "页面应默认按 125% 显示（字体更大）");
  assert.ok(html.includes("scrollRestoration"), "页面应阻止浏览器恢复上次滚动位置");
  assert.ok(html.includes("mainScrollEl.scrollLeft += e.deltaY"), "主表滚轮应转为横向滚动（不再需要滑到底部够横向滚动条）");
  assert.ok(html.includes("col-resizer"), "表头应提供列宽拖拽手柄");
  assert.ok(html.includes("DEFAULTS"), "列宽拖拽应有默认宽度数组");
  assert.ok(html.includes("col-dragging"), "列拖拽时表头应有拖拽态样式");
  assert.ok(html.includes("colGuide"), "列拖拽应显示竖线插入提示");
  assert.ok(html.includes("grs_cols"), "列顺序与列宽应持久化到 grs_cols");
  assert.ok(html.includes("applyColLayout"), "render 后应恢复自定义列布局");
  assert.ok(html.includes("tableScale"), "工具栏应提供表格大小滑块");
  assert.ok(html.includes("grs_tscale"), "表格缩放应持久化到 localStorage");
  assert.ok(html.includes("/api/open?path="), "本地仓库路径应可点击打开（链接到 /api/open）");
  assert.ok(html.includes("local-open"), "路径跳转链接应带 local-open 类（点击不离开页面）");
  assert.ok(html.includes("全部远程分支"), "远程分支列 tooltip 应列出全部远程分支");
  assert.ok(html.includes("全部本地分支"), "本地分支 tooltip 应列出全部本地分支");
  assert.ok(html.includes("branchNames"), "远程扫描应采集全部分支名（branchNames）");
  assert.ok(html.includes("远程分支全部"), "CSV 应导出全部分支列");
  assert.ok(gitInfoFor.toString().includes("for-each-ref"), "本地扫描应采集全部本地/远程跟踪分支（for-each-ref）");
});

test("repoUnchanged：缓存键匹配、listing 全等且 CI 在新鲜期内 → 复用", () => {
  const now = Date.parse("2026-11-28T00:00:00.000Z");
  const cacheKey = repoCacheKey("octo", "https://github.com/octo/demo", false);
  const prev = { cacheKey, ciCheckedAt: "2026-11-28T00:00:00.000Z", pushedAt: "p", stars: 1, forks: 0, openIssues: 2, openPRs: 0, branches: 1, releases: 0, isArchived: false, visibility: "PUBLIC", ci: { cls: "ok" }, cli: { state: "无", detail: null, src: "remote" } };
  const next = { cacheKey, pushedAt: "p", stars: 1, forks: 0, openIssues: 2, openPRs: 0, branches: 1, releases: 0, isArchived: false, visibility: "PUBLIC" };
  assert.equal(repoUnchanged(prev, next, { now }), true, "完全一致应判定无变化");
  assert.equal(repoUnchanged(prev, { ...next, stars: 2 }, { now }), false, "star 变化应视为有变更");
  assert.equal(repoUnchanged(prev, { ...next, pushedAt: "q" }, { now }), false, "push 变化应视为有变更");
  assert.equal(repoUnchanged(prev, { ...next, openIssues: 3 }, { now }), false, "issue 数变化应视为有变更");
  assert.equal(repoUnchanged(prev, { ...next, releases: 1 }, { now }), false, "发布数变化应视为有变更");
  assert.equal(repoUnchanged(prev, { ...next, visibility: "PRIVATE" }, { now }), false, "可见性变化应视为有变更");
  assert.equal(repoUnchanged(prev, { ...next, cacheKey: repoCacheKey("other", "https://github.com/octo/demo", false) }, { now }), false, "缓存键不同必须深扫");
  assert.equal(repoUnchanged({ ...prev, ciCheckedAt: "2026-11-27T23:00:00.000Z" }, next, { now }), false, "CI 检查超过 30 分钟必须深扫");
  assert.equal(repoUnchanged({ ...prev, ciCheckedAt: "2026-11-27T23:30:00.000Z" }, next, { now }), true, "CI 检查恰好 30 分钟仍可复用");
  assert.equal(repoUnchanged({ ...prev, ciCheckedAt: null }, next, { now }), false, "旧快照缺 CI 检查时间必须深扫");
  const legacyPrev = { ...prev };
  delete legacyPrev.cacheKey;
  assert.equal(repoUnchanged(legacyPrev, next, { now }), false, "旧快照缺缓存键必须深扫一次");
  assert.equal(repoUnchanged(null, next, { now }), false, "无上次快照应视为有变更");
  assert.equal(repoUnchanged({ ...prev, ci: { cls: "running" } }, next, { now }), false, "CI 运行中应重查");
});

test("repoCacheKey：账号、仓库与流量模式隔离，大小写与尾斜杠稳定", () => {
  const a = repoCacheKey("Octo", "https://github.com/Octo/Demo/", false);
  assert.equal(a, repoCacheKey("octo", "https://github.com/octo/demo", false));
  assert.notEqual(a, repoCacheKey("other", "https://github.com/octo/demo", false));
  assert.notEqual(a, repoCacheKey("octo", "https://github.com/octo/other", false));
  assert.notEqual(a, repoCacheKey("octo", "https://github.com/octo/demo", true));
  assert.match(a, /^v2\|schema3\|/);
});

test("renderDashboard：脚本应接入 scanInfo 与 /api/status（先探测再扫描 + 后台刷新）", () => {
  const html = renderDashboard({
    schema: 3, owner: "demo", avatarUrl: "", scannedAt: null, truncated: false, rate: null,
    totals: { repos: 0, totalRepos: 0, stars: 0, forks: 0, openIssues: 0, openPRs: 0, releases: 0, ciDone: 0, ciOk: 0, sizeTotal: 0 },
    rows: [],
  });
  assert.ok(html.includes("scanInfo"), "脚本应读取 scanInfo");
  assert.ok(html.includes("无变更·复用快照"), "应含复用模式文案");
  assert.ok(html.includes("强制全量"), "应含强制全量文案");
  assert.ok(html.includes("/api/status"), "应轮询 /api/status");
  assert.ok(html.includes('id="scanBtn"'), "应有扫描按钮");
});

test("manifestCliDetail：package.json bin / pyproject scripts / 无入口", () => {
  assert.match(manifestCliDetail("package.json", JSON.stringify({ bin: "cli.js" })), /^package\.json bin/);
  assert.match(manifestCliDetail("package.json", JSON.stringify({ bin: { gsh: "./bin/gsh.js" } })), /gsh/);
  assert.equal(manifestCliDetail("package.json", JSON.stringify({ name: "x" })), null);
  assert.match(manifestCliDetail("pyproject.toml", "[project.scripts]\ntts-multimodel = \"integrated_app.cli:main\"\n"), /tts-multimodel/);
  assert.equal(manifestCliDetail("pyproject.toml", "[project]\nname = \"x\"\n"), null);
  assert.equal(manifestCliDetail("setup.py", "setup(name='x')\n"), null);
  assert.match(manifestCliDetail("setup.py", "entry_points={'console_scripts': ['x= x']}"), /entry_points/);
  assert.match(manifestCliDetail("Cargo.toml", "[[bin]]\nname = \"x\"\n"), /\[\[bin\]\]/);
  assert.equal(manifestCliDetail("setup.py", "this is { invalid toml"), null);
});

test("classifyCli：入口优先，其次脚本集，最后无", () => {
  assert.equal(classifyCli({ hasEntry: true, entryDetail: "bin", hasScriptDir: true }).state, "CLI");
  assert.equal(classifyCli({ hasEntry: false, entryDetail: null, hasScriptDir: true }).state, "脚本集");
  assert.equal(classifyCli({ hasEntry: false, entryDetail: null, hasScriptDir: false }).state, "无");
});

test("detectCliLocal：bin 清单 / cli 命名文件 / 脚本集 / 空目录 / 重目录跳过", () => {
  const base = mkdtempSync(join(tmpdir(), "grs-cli-"));
  try {
    // 1. package.json bin → CLI
    mkdirSync(base + "/a", { recursive: true });
    writeFileSync(base + "/a/package.json", JSON.stringify({ bin: { tool: "./cli.js" } }));
    assert.equal(detectCliLocal(base + "/a").state, "CLI");
    // 2. cli 命名文件 → CLI
    mkdirSync(base + "/b/pkg", { recursive: true });
    writeFileSync(base + "/b/pkg/cli.py", "import argparse\n");
    const b = detectCliLocal(base + "/b");
    assert.equal(b.state, "CLI");
    assert.match(b.detail, /pkg\/cli\.py/);
    // 3. 仅 scripts/ 目录 → 脚本集
    mkdirSync(base + "/c/scripts", { recursive: true });
    writeFileSync(base + "/c/scripts/gen.py", "print(1)\n");
    assert.equal(detectCliLocal(base + "/c").state, "脚本集");
    // 4. 空目录 → 无
    mkdirSync(base + "/d", { recursive: true });
    assert.equal(detectCliLocal(base + "/d").state, "无");
    // 5. node_modules 里的 cli.js 不算入口
    mkdirSync(base + "/e/node_modules/pkg", { recursive: true });
    writeFileSync(base + "/e/node_modules/pkg/cli.js", "x");
    assert.equal(detectCliLocal(base + "/e").state, "无");
    // 6. 目录不存在 → 无（不抛）
    assert.equal(detectCliLocal(base + "/nope").state, "无");
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("detectCliRemote：树内 cli 文件 / 清单 / 脚本目录", () => {
  assert.equal(detectCliRemote(["src", "main.py", "nekogal_dl/cli.py"], {}).state, "CLI");
  assert.equal(detectCliRemote(["src", "main.py"], { "pyproject.toml": "[project.scripts]\nx = \"x:main\"\n" }).state, "CLI");
  assert.equal(detectCliRemote(["src", "scripts/run.py", "README.md"], {}).state, "脚本集");
  assert.equal(detectCliRemote(["src", "README.md"], {}).state, "无");
  assert.equal(detectCliRemote([], {}).state, "无");
});

test("repoUnchanged：旧快照缺 CLI 结果 → 视为有变更（触发一次深扫补列）", () => {
  const now = Date.parse("2026-11-28T00:00:00.000Z");
  const cacheKey = repoCacheKey("octo", "https://github.com/octo/demo", false);
  const base = { cacheKey, ciCheckedAt: "2026-11-28T00:00:00.000Z", pushedAt: "t", stars: 0, forks: 0, openIssues: 0, openPRs: 0, branches: 1, branchNames: ["main"], releases: 0, isArchived: false, visibility: "PUBLIC", ci: { cls: "ok" } };
  const next = { ...base };
  assert.equal(repoUnchanged({ ...base, cli: { state: "无", detail: null, src: "remote" } }, next, { now }), true);
  assert.equal(repoUnchanged(base, next, { now }), false);
});

test("renderDashboard:CLI 列已接入表头与脚本", () => {
  const data = {
    schema: 3, owner: "demo", avatarUrl: "", scannedAt: "2026-09-21T00:00:00Z", truncated: false, rate: null,
    totals: { repos: 1, totalRepos: 1, stars: 0, forks: 0, openIssues: 0, openPRs: 0, releases: 0, ciDone: 0, ciOk: 0 },
    rows: [
      { name: "a", url: "u", description: "d", visibility: "PUBLIC", isArchived: false, isFork: false, createdAt: "2026-01-01T00:00:00Z", pushedAt: "2026-09-21T00:00:00Z", stars: 0, forks: 0, size: 0, openIssues: 0, openPRs: 0, branches: 1, defaultBranch: "main", license: null, licenseUrl: null, releases: 0, latestRelease: null, ci: { state: "无 CI 记录", cls: "none", workflow: null, ref: null, ranAt: null, url: null, trend: [] }, language: "Python", langColor: "#3572A5", lastCommit: null, cli: { state: "CLI", detail: "pyproject scripts: x", src: "remote" } },
    ],
  };
  const html = renderDashboard(data);
  assert.ok(html.includes('data-key="cli"'), "应有 CLI 表头");
  assert.ok(html.includes("cliCell"), "脚本应含 cliCell 渲染函数");
  assert.ok(html.includes("cli.sortKey") || html.includes("cli:"), "脚本应含 CLI 排序接入");
});

/* ---------------- R2 P1-3 / P2-8 落地用例：路径脱敏与审计日志 ---------------- */

test("maskLocalPath/unmaskLocalPath：主目录下相对化且往返一致（R2 P1-3）", () => {
  const home = homedir();
  const a = join(home, "Repo");
  assert.equal(maskLocalPath(a), "~/Repo", "主目录直属仓库应相对化为 ~/Repo");
  assert.equal(unmaskLocalPath(maskLocalPath(a)), a, "往返应还原为原路径");
  const b = join(home, "Desktop", "x");
  assert.equal(unmaskLocalPath(maskLocalPath(b)), b, "子目录往返一致");
  const c = "D:\\Other\\repo";
  assert.equal(maskLocalPath(c), c, "非主目录路径原样保留");
  assert.equal(unmaskLocalPath(c), c, "非主目录路径不受影响");
  assert.equal(maskLocalPath(null), null);
  assert.equal(maskLocalPath(""), "");
  assert.equal(unmaskLocalPath("~"), home, "~ 展开为主目录");
});

test("appendAudit：JSONL 写入、明文/HMAC 模式与可重算校验（R2 P2-8，临时文件）", (t) => {
  const tmp = join(tmpdir(), "audit-r2-test-" + process.pid + "-" + Date.now() + ".jsonl");
  t.after(() => { try { unlinkSync(tmp); } catch { /* 清理临时文件 */ } });
  const entry1 = { ts: "t1", event: "scan_completed", owner: "me", mode: "full", source: "cli", repos: 3, durationMs: 100 };
  const row1 = appendAudit(entry1, tmp);
  assert.equal(row1.hmac, null, "未设 SCAN_AUDIT_KEY 时为明文模式（hmac=null）");
  const rows1 = loadAuditRows(tmp);
  assert.equal(rows1.length, 1, "应写入 1 行");
  assert.equal(rows1[0].event, "scan_completed");
  assert.equal(rows1[0].source, "cli");
  process.env.SCAN_AUDIT_KEY = "test-key";
  try {
    const entry2 = { ts: "t2", event: "scan_completed", owner: "me", mode: "auto", source: "startup", repos: 5, durationMs: 200 };
    const row2 = appendAudit(entry2, tmp);
    assert.ok(row2.hmac && /^[0-9a-f]{64}$/.test(row2.hmac), "HMAC 应为 64 位 hex");
    const rows2 = loadAuditRows(tmp);
    assert.equal(rows2.length, 2, "应追加为第 2 行");
    const expect = createHmac("sha256", "test-key").update(JSON.stringify(entry2)).digest("hex");
    assert.equal(rows2[1].hmac, expect, "HMAC 可按行体重算验证（防篡改）");
    assert.equal(rows2[0].hmac, null, "首行仍是明文模式写入时的记录");
  } finally {
    delete process.env.SCAN_AUDIT_KEY;
  }
});

/* ---------------- 展示/评分口径单一来源（债#11，2026-11-07 收敛） ----------------
 * 五个口径函数只活在 assets/display-format.mjs：服务端 import 后 re-export，浏览器端由
 * render-dashboard 去掉 export 注入成页面全局。本用例守三件事：
 *   ① 服务端导出的就是同一模块的同一函数对象（不是「同款实现」，是同源）；
 *   ② 客户端源码里不得重新长出副本（回潮即红，这是原来对拍断言真正想要的不变量）；
 *   ③ 注入页面的共享块确实排在客户端块之前，且 vm 里跑完它就拿到五个全局函数。 */

test("口径单一来源：scan-core 与 display-format 是同一份实现（债#11）", () => {
  // 同一函数对象才算同源；只要有人把实现抄回 scan-core，「同输入同输出」可能仍绿，但这里会立刻红
  assert.equal(scoreOf, displayFormat.scoreOf, "scan-core 的 scoreOf 应是 display-format 的同一函数对象");
  assert.equal(gradeOf, displayFormat.gradeOf, "scan-core 的 gradeOf 应是同一函数对象");
  assert.equal(esc, displayFormat.esc, "scan-core 的 esc 应是同一函数对象");
  assert.equal(relTime, displayFormat.relTime, "scan-core 的 relTime 应是同一函数对象");
  assert.equal(fullTime, displayFormat.fullTime, "scan-core 的 fullTime 应是同一函数对象");
});

test("口径单一来源：客户端不再持有 esc/relTime/fullTime/scoreOf/gradeOf 副本（债#11）", () => {
  const clientSrc = readFileSync(new URL("../assets/dashboard-client.js", import.meta.url), "utf8");
  for (const name of ["esc", "relTime", "fullTime", "scoreOf", "gradeOf"]) {
    assert.equal(clientSrc.indexOf("function " + name + "("), -1,
      "客户端不应再定义 " + name + "()，改口径请改 assets/display-format.mjs");
  }
  // 客户端确实还在用它们（否则说明迁移写漏了调用点，页面会静默少算分）
  assert.ok(clientSrc.indexOf("scoreOf(") >= 0 && clientSrc.indexOf("gradeOf(") >= 0, "客户端应仍调用 scoreOf/gradeOf");
});

test("口径单一来源：页面注入顺序与浏览器全局可见性（债#11）", () => {
  const html = renderDashboard({
    schema: 3, owner: "demo", avatarUrl: "", scannedAt: null, truncated: false, rate: null,
    totals: { repos: 0, totalRepos: 0, stars: 0, forks: 0, openIssues: 0, openPRs: 0, releases: 0, ciDone: 0, ciOk: 0, sizeTotal: 0 },
    rows: [],
  });
  const tags = html.match(/<script[^>]*>[\s\S]*?<\/script[^>]*>/gi) || [];
  // 数据块、共享口径块、客户端块三段都在
  assert.equal(tags.length, 3, "应恰好三个脚本块：数据 / 共享口径 / 客户端");
  const shared = tags[1].slice(8, -9);
  const client = tags[2].slice(8, -9);
  assert.ok(shared.indexOf("function scoreOf(") >= 0, "第二个脚本块应是共享口径（在客户端之前）");
  assert.ok(!/^\s*export\b/m.test(shared), "注入前必须去掉行首 export 关键字，否则经典脚本语法错误");
  assert.equal(client.indexOf("function scoreOf("), -1, "客户端块不应再带副本");
  // 在 vm 里按页面顺序跑共享块，五个函数应成为该全局对象上的可调用属性（浏览器里的 window.xxx）
  const sandbox = {};
  vm.runInNewContext(shared, sandbox, { filename: "display-format.inline.js" });
  for (const name of ["esc", "relTime", "fullTime", "scoreOf", "gradeOf"]) {
    assert.equal(typeof sandbox[name], "function", "共享块执行后应暴露全局 " + name);
  }
});

