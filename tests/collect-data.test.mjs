// collectData / ghAsync 编排与降级链桩测（对应 Flash 修复 测试P1-3，2026-10-15）
// 手段：PATH 隔离使 gh 子进程必然 ENOENT → ghAsync 走 GH_TOKEN 直连兜底（canDirectFallback 决策被守护）；
//       传输层经 setHttpsTransport 显式注入（debt#10 修复后的正式接口），按 URL 分发脚本化响应。
// 全离线：不触网、不依赖真实凭据、不读真实 gh 登录态；仓库取数不落盘（collectData 只返回内存 data）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { collectData, ghAsync, setHttpsTransport, repoCacheKey, repoUnchanged } from "../scripts/scan-core.mjs";

const REAL_PATH = process.env.PATH;
const REAL_TOKEN = process.env.GH_TOKEN;
const REAL_GITHUB_TOKEN = process.env.GITHUB_TOKEN;
const REAL_TLS = process.env.SCAN_INSECURE_TLS;
const REAL_TRAFFIC = process.env.SCAN_WITH_TRAFFIC;

/* 保存现场并在用例后恢复：PATH 隔离 + 凭据 + 传输层注入三件套 */
function isolate(t) {
  const sandbox = mkdtempSync(join(tmpdir(), "ghrs-isolate-"));
  process.env.PATH = sandbox; // 空目录：gh / git 均不可执行 → execFile ENOENT
  delete process.env.SCAN_INSECURE_TLS;
  delete process.env.SCAN_WITH_TRAFFIC;
  t.after(() => {
    process.env.PATH = REAL_PATH;
    if (REAL_TOKEN === undefined) delete process.env.GH_TOKEN; else process.env.GH_TOKEN = REAL_TOKEN;
    if (REAL_GITHUB_TOKEN === undefined) delete process.env.GITHUB_TOKEN; else process.env.GITHUB_TOKEN = REAL_GITHUB_TOKEN;
    if (REAL_TLS === undefined) delete process.env.SCAN_INSECURE_TLS; else process.env.SCAN_INSECURE_TLS = REAL_TLS;
    if (REAL_TRAFFIC === undefined) delete process.env.SCAN_WITH_TRAFFIC; else process.env.SCAN_WITH_TRAFFIC = REAL_TRAFFIC;
    rmSync(sandbox, { recursive: true, force: true });
  });
  return sandbox;
}

function setToken(v) {
  process.env.GH_TOKEN = v;
  delete process.env.GITHUB_TOKEN;
}

/* 按调用顺序分发响应的最小传输桩（形状与 node:https 一致：Agent + request） */
function scriptHttps(t, handlers) {
  const state = { requests: [] };
  const restore = setHttpsTransport({
    Agent: function () {},
    request: function (url, options, cb) {
      state.requests.push({ url, options });
      const hit = handlers.find((h) => h.match(url)) || { status: 404, text: "{}" };
      const resHandlers = {};
      const res = { statusCode: hit.status, on: (ev, fn) => { resHandlers[ev] = fn; } };
      setImmediate(() => {
        cb(res);
        setImmediate(() => {
          if (resHandlers.data && hit.text != null) resHandlers.data(Buffer.from(hit.text));
          if (resHandlers.end) resHandlers.end();
        });
      });
      return { on: () => {}, end: () => {}, destroy: () => {} };
    },
  });
  t.after(restore);
  return state;
}

const ISO = (days) => new Date(Date.now() - days * 86400000).toISOString();
const REPO_NODE = {
  name: "demo-collect", description: "编排桩测样本仓", url: "https://github.com/octo/demo-collect",
  visibility: "PUBLIC", isArchived: false, isFork: false,
  createdAt: ISO(400), pushedAt: ISO(1), stargazerCount: 3, forkCount: 1, diskUsage: 128,
  primaryLanguage: { name: "TypeScript" }, licenseInfo: null, defaultBranchRef: { name: "main" },
  issues: { totalCount: 2 }, pullRequests: { totalCount: 1 }, refs: { totalCount: 1, nodes: [{ name: "main" }] },
  releases: { totalCount: 0 }, latestRelease: null,
};

function cachedRow(owner, overrides = {}) {
  return {
    name: REPO_NODE.name,
    url: `https://github.com/${owner}/${REPO_NODE.name}`,
    cacheKey: repoCacheKey(owner, `https://github.com/${owner}/${REPO_NODE.name}`, false),
    ciCheckedAt: new Date().toISOString(),
    pushedAt: REPO_NODE.pushedAt,
    stars: REPO_NODE.stargazerCount,
    forks: REPO_NODE.forkCount,
    openIssues: REPO_NODE.issues.totalCount,
    openPRs: REPO_NODE.pullRequests.totalCount,
    branches: REPO_NODE.refs.totalCount,
    branchNames: ["main"],
    releases: 0,
    isArchived: false,
    visibility: "PUBLIC",
    ci: { state: "无 CI 记录", cls: "none", workflow: null, ref: null, ranAt: null, url: null, trend: [] },
    cli: { state: "无", detail: null, src: "remote" },
    traffic: null,
    ...overrides,
  };
}

/* ---------------- ghAsync 降级决策链 ---------------- */

test("ghAsync：gh 不可用（ENOENT）且设 GH_TOKEN → 自动走直连兜底并返回结果", async (t) => {
  isolate(t);
  setToken("test-token");
  scriptHttps(t, [
    { match: (u) => u === "https://api.github.com/user", status: 200, text: JSON.stringify({ login: "octo" }) },
  ]);
  const out = await ghAsync(["api", "user", "--jq", ".login"]);
  assert.equal(out, "octo", "兜底通道应完成本次取数（gh ENOENT → directApi）");
});

test("ghAsync：gh 不可用且无任何 token → 不兜底，直接抛出原始错误", async (t) => {
  isolate(t);
  delete process.env.GH_TOKEN;
  delete process.env.GITHUB_TOKEN;
  scriptHttps(t, []); // 不应被调用；若被调用会因缺桩步骤失败，从而暴露兜底误触发
  await assert.rejects(() => ghAsync(["api", "user"]), /ENOENT/);
});

/* ---------------- collectData 全编排（分页 → 深扫 → 汇总契约） ---------------- */

test("collectData：单页单仓全量编排的字段契约与 scanInfo 统计", async (t) => {
  isolate(t);
  setToken("test-token");
  const state = scriptHttps(t, [
    { match: (u) => u === "https://api.github.com/user", status: 200, text: JSON.stringify({ login: "octo" }) },
    { match: (u) => u.includes("/graphql"), status: 200, text: JSON.stringify({
        data: { user: { login: "octo", avatarUrl: "", repositories: {
          totalCount: 1, pageInfo: { hasNextPage: false, endCursor: null }, nodes: [REPO_NODE] } } } }) },
    { match: (u) => u.includes("/actions/runs"), status: 200, text: JSON.stringify({ workflow_runs: [] }) },
    { match: (u) => u.includes("/commits"), status: 200, text: JSON.stringify([]) },
    { match: (u) => u.includes("/git/trees"), status: 200, text: JSON.stringify({ tree: [] }) },
    { match: (u) => u.includes("/rate_limit"), status: 200, text: JSON.stringify({ resources: { core: { limit: 5000, remaining: 4999, reset: 1789999999 } } }) },
  ]);
  const data = await collectData("octo", { local: false });

  assert.equal(data.schema, 3);
  assert.equal(data.owner, "octo");
  assert.equal(data.truncated, false);
  assert.equal(data.totals.repos, 1);
  assert.equal(data.totals.stars, 3);
  assert.equal(data.totals.openIssues, 2);
  const row = data.rows[0];
  assert.equal(row.name, "demo-collect");
  assert.equal(row.pushedAt, REPO_NODE.pushedAt);
  assert.equal(row.license, null, "licenseInfo 为 null → 不再请求 license 接口");
  assert.equal(row.ci.state, "无 CI 记录", "workflow_runs 为空 → 无 CI 记录");
  assert.equal(row.ci.cls, "none");
  assert.equal(row.cli.state, "无", "文件树为空 → CLI 三态判定为「无」");
  assert.equal(data.scanInfo.mode, "incremental");
  assert.equal(data.scanInfo.deepScanned, 1);
  assert.equal(data.scanInfo.reused, 0);
  assert.equal(data.localScan, null, "opts.local=false → 不做本地对照");
  assert.equal(data.rate.remaining, 4999);
  // 编排内请求次数守卫：显式传 owner 时跳过 /user 探测（collectData 内 ownerArg || ...），实际序 = graphql + actions + commits + trees + rate_limit = 5；不得有 license/contents 等多余请求
  assert.equal(state.requests.length, 5, "实际请求序（显式 owner 跳过 /user 探测）：" + state.requests.map((r) => r.url).join(", "));
});

test("collectData：同账号新鲜缓存完全复用，只发 listing 与配额请求", async (t) => {
  isolate(t);
  setToken("test-token");
  const prevRow = cachedRow("octo");
  const state = scriptHttps(t, [
    { match: (u) => u.includes("/graphql"), status: 200, text: JSON.stringify({
        data: { user: { login: "octo", avatarUrl: "", repositories: {
          totalCount: 1, pageInfo: { hasNextPage: false, endCursor: null }, nodes: [REPO_NODE] } } } }) },
    { match: (u) => u.includes("/rate_limit"), status: 200, text: JSON.stringify({ resources: { core: { limit: 5000, remaining: 4999, reset: 1789999999 } } }) },
  ]);
  const data = await collectData("octo", { local: false, snapshot: { rows: [prevRow] } });
  assert.equal(data.scanInfo.mode, "reuse");
  assert.equal(data.scanInfo.deepScanned, 0);
  assert.equal(data.scanInfo.reused, 1);
  assert.equal(data.rows[0].ciCheckedAt, prevRow.ciCheckedAt);
  assert.equal(state.requests.length, 2, "复用仓不得请求 Actions/提交/文件树");
});

test("collectData：跨账号同名仓不得复用旧缓存", async (t) => {
  isolate(t);
  setToken("test-token");
  const otherNode = { ...REPO_NODE, url: "https://github.com/other/demo-collect", licenseInfo: { spdxId: "MIT", name: "MIT License" } };
  const state = scriptHttps(t, [
    { match: (u) => u.includes("/graphql"), status: 200, text: JSON.stringify({
        data: { user: { login: "other", avatarUrl: "", repositories: {
          totalCount: 1, pageInfo: { hasNextPage: false, endCursor: null }, nodes: [otherNode] } } } }) },
    { match: (u) => u.includes("/license"), status: 200, text: JSON.stringify({ html_url: "https://github.com/other/demo-collect/blob/main/LICENSE" }) },
    { match: (u) => u.includes("/actions/runs"), status: 200, text: JSON.stringify({ workflow_runs: [] }) },
    { match: (u) => u.includes("/commits"), status: 200, text: JSON.stringify([]) },
    { match: (u) => u.includes("/git/trees"), status: 200, text: JSON.stringify({ tree: [] }) },
    { match: (u) => u.includes("/rate_limit"), status: 200, text: JSON.stringify({ resources: { core: { limit: 5000, remaining: 4999, reset: 1789999999 } } }) },
  ]);
  const prevRow = cachedRow("octo", { licenseUrl: "https://github.com/octo/demo-collect/blob/main/LICENSE" });
  const data = await collectData("other", { local: false, snapshot: { rows: [prevRow] } });
  assert.equal(data.scanInfo.deepScanned, 1);
  assert.equal(data.rows[0].cacheKey, repoCacheKey("other", otherNode.url, false));
  assert.equal(data.rows[0].licenseUrl, "https://github.com/other/demo-collect/blob/main/LICENSE");
  assert.ok(state.requests.some((r) => r.url.includes("/actions/runs")), "跨账号必须重新拉取明细");
  assert.ok(state.requests.some((r) => r.url.includes("/license")), "跨账号不得继承旧许可证链接");
});

test("collectData：CI 检查超时后即使 listing 未变也重新深扫", async (t) => {
  isolate(t);
  setToken("test-token");
  const prevRow = cachedRow("octo", { ciCheckedAt: new Date(Date.now() - 31 * 60 * 1000).toISOString() });
  scriptHttps(t, [
    { match: (u) => u.includes("/graphql"), status: 200, text: JSON.stringify({
        data: { user: { login: "octo", avatarUrl: "", repositories: {
          totalCount: 1, pageInfo: { hasNextPage: false, endCursor: null }, nodes: [REPO_NODE] } } } }) },
    { match: (u) => u.includes("/actions/runs"), status: 200, text: JSON.stringify({ workflow_runs: [] }) },
    { match: (u) => u.includes("/commits"), status: 200, text: JSON.stringify([]) },
    { match: (u) => u.includes("/git/trees"), status: 200, text: JSON.stringify({ tree: [] }) },
    { match: (u) => u.includes("/rate_limit"), status: 200, text: JSON.stringify({ resources: { core: { limit: 5000, remaining: 4999, reset: 1789999999 } } }) },
  ]);
  const data = await collectData("octo", { local: false, snapshot: { rows: [prevRow] } });
  assert.equal(data.scanInfo.mode, "incremental");
  assert.equal(data.scanInfo.deepScanned, 1);
  assert.ok(Date.parse(data.rows[0].ciCheckedAt) > Date.parse(prevRow.ciCheckedAt));
});

test("collectData：流量开关变化会使缓存失效并重采流量", async (t) => {
  isolate(t);
  setToken("test-token");
  process.env.SCAN_WITH_TRAFFIC = "1";
  const prevRow = cachedRow("octo", { traffic: { views: 99, viewUniques: 9, clones: 8, cloneUniques: 7 } });
  scriptHttps(t, [
    { match: (u) => u.includes("/graphql"), status: 200, text: JSON.stringify({
        data: { user: { login: "octo", avatarUrl: "", repositories: {
          totalCount: 1, pageInfo: { hasNextPage: false, endCursor: null }, nodes: [REPO_NODE] } } } }) },
    { match: (u) => u.includes("/actions/runs"), status: 200, text: JSON.stringify({ workflow_runs: [] }) },
    { match: (u) => u.includes("/traffic/views"), status: 200, text: JSON.stringify({ views: [{ count: 2, uniques: 1 }] }) },
    { match: (u) => u.includes("/traffic/clones"), status: 200, text: JSON.stringify({ clones: [{ count: 3, uniques: 2 }] }) },
    { match: (u) => u.includes("/commits"), status: 200, text: JSON.stringify([]) },
    { match: (u) => u.includes("/git/trees"), status: 200, text: JSON.stringify({ tree: [] }) },
    { match: (u) => u.includes("/rate_limit"), status: 200, text: JSON.stringify({ resources: { core: { limit: 5000, remaining: 4999, reset: 1789999999 } } }) },
  ]);
  const data = await collectData("octo", { local: false, snapshot: { rows: [prevRow] } });
  assert.equal(data.scanInfo.deepScanned, 1);
  assert.deepEqual(data.rows[0].traffic, { views: 2, viewUniques: 1, clones: 3, cloneUniques: 2 });
  assert.equal(data.rows[0].cacheKey, repoCacheKey("octo", REPO_NODE.url, true));
});

test("collectData：关闭流量后不得继承旧流量", async (t) => {
  isolate(t);
  setToken("test-token");
  const prevRow = cachedRow("octo", {
    cacheKey: repoCacheKey("octo", REPO_NODE.url, true),
    traffic: { views: 99, viewUniques: 9, clones: 8, cloneUniques: 7 },
  });
  const state = scriptHttps(t, [
    { match: (u) => u.includes("/graphql"), status: 200, text: JSON.stringify({
        data: { user: { login: "octo", avatarUrl: "", repositories: {
          totalCount: 1, pageInfo: { hasNextPage: false, endCursor: null }, nodes: [REPO_NODE] } } } }) },
    { match: (u) => u.includes("/actions/runs"), status: 200, text: JSON.stringify({ workflow_runs: [] }) },
    { match: (u) => u.includes("/commits"), status: 200, text: JSON.stringify([]) },
    { match: (u) => u.includes("/git/trees"), status: 200, text: JSON.stringify({ tree: [] }) },
    { match: (u) => u.includes("/rate_limit"), status: 200, text: JSON.stringify({ resources: { core: { limit: 5000, remaining: 4999, reset: 1789999999 } } }) },
  ]);
  const data = await collectData("octo", { local: false, snapshot: { rows: [prevRow] } });
  assert.equal(data.scanInfo.deepScanned, 1);
  assert.equal(data.rows[0].traffic, null);
  assert.equal(data.rows[0].cacheKey, repoCacheKey("octo", REPO_NODE.url, false));
  assert.ok(!state.requests.some((r) => r.url.includes("/traffic/")), "关闭流量时不得请求流量接口");
});

/* ---------------- 降级留痕：失败与「真的没有」必须可区分，且不得被增量复用固化 ---------------- */

test("collectData：Actions 接口失败 → 该行标记 fetchErrors，且不会被判为可复用", async (t) => {
  isolate(t);
  setToken("test-token");
  scriptHttps(t, [
    { match: (u) => u.includes("/graphql"), status: 200, text: JSON.stringify({
        data: { user: { login: "octo", avatarUrl: "", repositories: {
          totalCount: 1, pageInfo: { hasNextPage: false, endCursor: null }, nodes: [REPO_NODE] } } } }) },
    // 403 非 transient（重试只认 5xx/429），一次就落到 catch
    { match: (u) => u.includes("/actions/runs"), status: 403, text: JSON.stringify({ message: "Forbidden" }) },
    { match: (u) => u.includes("/commits"), status: 200, text: JSON.stringify([]) },
    { match: (u) => u.includes("/git/trees"), status: 200, text: JSON.stringify({ tree: [] }) },
    { match: (u) => u.includes("/rate_limit"), status: 200, text: JSON.stringify({ resources: { core: { limit: 5000, remaining: 4999, reset: 1789999999 } } }) },
  ]);
  const data = await collectData("octo", { local: false });
  const row = data.rows[0];
  assert.deepEqual(row.fetchErrors, ["actions"], "接口失败必须留痕，而不是与「无 CI 记录」同形");
  assert.equal(data.scanInfo.fetchErrorRows, 1);

  // 同一行再来一次：列表字段没变，但上次有字段没取到 ⇒ 必须重扫，不能把失败结论缓存成事实
  assert.equal(repoUnchanged(row, { ...row }), false, "有 fetchErrors 的行不得判为可复用");
  const clean = { ...row, ciCheckedAt: new Date().toISOString() };
  delete clean.fetchErrors;
  assert.equal(repoUnchanged(clean, clean), true, "无失败标记且 CI 检查时间新鲜的同构行仍应按原口径复用");
});
