const CACHE_VERSION = 2;
const CI_CACHE_TTL_MS = 30 * 60 * 1000;

export function repoCacheKey(owner, repoUrl, withTraffic = false) {
  return [
    "v" + CACHE_VERSION,
    "schema3",
    String(owner || "").trim().toLowerCase(),
    String(repoUrl || "").trim().replace(/\/+$/, "").toLowerCase(),
    withTraffic ? "traffic" : "no-traffic",
  ].join("|");
}

export function repoUnchanged(prevRow, next, opts = {}) {
  if (!prevRow || !next || !prevRow.cacheKey || prevRow.cacheKey !== next.cacheKey) return false;
  const now = Number.isFinite(opts.now) ? opts.now : Date.now();
  const ttl = Number.isFinite(opts.ciTtlMs) ? opts.ciTtlMs : CI_CACHE_TTL_MS;
  const checkedAt = Date.parse(prevRow.ciCheckedAt);
  const ciFresh = Number.isFinite(checkedAt) && checkedAt <= now && now - checkedAt <= ttl;
  return prevRow.pushedAt === next.pushedAt
    && prevRow.stars === next.stars
    && prevRow.forks === next.forks
    && prevRow.openIssues === next.openIssues
    && prevRow.openPRs === next.openPRs
    && prevRow.branches === next.branches
    && (prevRow.branchNames || []).join("\n") === (next.branchNames || []).join("\n")
    && prevRow.releases === next.releases
    && prevRow.isArchived === next.isArchived
    && prevRow.visibility === next.visibility
    && !!prevRow.cli
    && !(prevRow.fetchErrors && prevRow.fetchErrors.length)
    && (!prevRow.ci || prevRow.ci.cls !== "running")
    && ciFresh;
}
